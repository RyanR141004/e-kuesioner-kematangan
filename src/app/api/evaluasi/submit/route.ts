import { createClient } from '@/lib/supabase/server';
import { calculateTotalScore, getMaturityLevelLabel } from '@/lib/utils';
import { NextResponse } from 'next/server';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JUMLAH_PERTANYAAN = 11;

export async function POST(request: Request) {
  try {
    const supabase = await createClient();

    // Pastikan user sudah login (ambil identitas dari sesi, bukan dari body)
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Sesi login tidak valid atau sudah berakhir. Silakan login ulang.' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const { kelembagaan_id, periode_tahun, jawaban } = body;
    const opd_id = user.id;

    // Validate input
    if (!kelembagaan_id || !UUID_REGEX.test(kelembagaan_id)) {
      return NextResponse.json(
        { error: 'Kelembagaan belum dipilih atau tidak valid' },
        { status: 400 }
      );
    }

    if (!Array.isArray(jawaban) || jawaban.length !== JUMLAH_PERTANYAAN) {
      return NextResponse.json(
        { error: `Jawaban harus lengkap untuk ${JUMLAH_PERTANYAAN} pertanyaan` },
        { status: 400 }
      );
    }

    // Validate each jawaban
    for (const j of jawaban) {
      if (!j.variabel_id || !UUID_REGEX.test(j.variabel_id)) {
        return NextResponse.json(
          { error: 'Variabel evaluasi tidak dikenali. Hubungi admin untuk memeriksa data variabel.' },
          { status: 400 }
        );
      }

      const tingkat = Number(j.tingkat_capaian);
      if (!Number.isInteger(tingkat) || tingkat < 1 || tingkat > 5) {
        return NextResponse.json(
          { error: 'Tingkat capaian harus antara 1-5' },
          { status: 400 }
        );
      }

      // Link data dukung bersifat opsional (bukti diunggah lewat folder Drive master).
      // Jika tetap dikirim, pastikan formatnya URL yang valid.
      if (j.link_drive_dukung) {
        try {
          new URL(j.link_drive_dukung);
        } catch {
          return NextResponse.json(
            { error: `URL tidak valid: ${j.link_drive_dukung}` },
            { status: 400 }
          );
        }
      }
    }

    const jawabanBersih = jawaban.map((j: any) => ({
      variabel_id: j.variabel_id,
      tingkat_capaian: Number(j.tingkat_capaian),
      link_drive_dukung: j.link_drive_dukung || null,
    }));

    const periode = Number(periode_tahun) || new Date().getFullYear();

    // Utama: function database yang atomik (insert baru / timpa data lama)
    const { data: rpcData, error: rpcError } = await supabase.rpc('submit_evaluasi', {
      p_kelembagaan_id: kelembagaan_id,
      p_periode_tahun: periode,
      p_jawaban: jawabanBersih,
    });

    if (!rpcError && rpcData) {
      return NextResponse.json({
        success: true,
        transaksi_id: rpcData.transaksi_id,
        total_skor: Number(rpcData.total_skor),
        level_kematangan: rpcData.level_kematangan,
        tanggal_submit: rpcData.tanggal_submit,
        overwritten: !!rpcData.overwritten,
        message: rpcData.overwritten
          ? 'Evaluasi berhasil diperbarui (data lama ditimpa).'
          : 'Evaluasi berhasil disimpan!',
      });
    }

    // Function belum dipasang di database -> pakai cara lama (insert biasa)
    const functionMissing =
      rpcError?.code === 'PGRST202' || rpcError?.code === '42883';

    if (rpcError && !functionMissing) {
      console.error('RPC submit_evaluasi error:', rpcError);
      return NextResponse.json(
        { error: rpcError.message || 'Gagal menyimpan evaluasi' },
        { status: 400 }
      );
    }

    console.warn('Function submit_evaluasi belum tersedia, menggunakan insert biasa. Jalankan supabase/migration_v3_submit_overwrite.sql');

    // Calculate maturity
    const scores = jawabanBersih.map((j) => j.tingkat_capaian);
    const totalSkor = calculateTotalScore(scores);
    const levelKematangan = getMaturityLevelLabel(totalSkor);

    // Insert transaksi
    const { data: transaksi, error: transaksiError } = await supabase
      .from('transaksi_evaluasi')
      .insert({
        opd_id,
        kelembagaan_id,
        periode_tahun: periode,
        total_skor: totalSkor,
        level_kematangan: levelKematangan,
        status: 'submitted',
      })
      .select()
      .single();

    if (transaksiError || !transaksi) {
      console.error('Transaksi error:', transaksiError);
      return NextResponse.json(
        { error: 'Gagal menyimpan transaksi: ' + (transaksiError?.message || 'tidak diketahui') },
        { status: 500 }
      );
    }

    // Insert detail jawaban
    const detailData = jawabanBersih.map((j) => ({
      transaksi_id: transaksi.id,
      ...j,
    }));

    const { error: detailError } = await supabase
      .from('detail_jawaban')
      .insert(detailData);

    if (detailError) {
      console.error('Detail error:', detailError);
      // Rollback transaksi
      await supabase.from('transaksi_evaluasi').delete().eq('id', transaksi.id);
      return NextResponse.json(
        { error: 'Gagal menyimpan detail jawaban: ' + detailError.message },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      transaksi_id: transaksi.id,
      total_skor: totalSkor,
      level_kematangan: levelKematangan,
      tanggal_submit: transaksi.tanggal_submit || transaksi.created_at || new Date().toISOString(),
      overwritten: false,
      message: 'Evaluasi berhasil disimpan!',
    });
  } catch (error: any) {
    console.error('Submit error:', error);
    return NextResponse.json(
      { error: 'Terjadi kesalahan server: ' + error.message },
      { status: 500 }
    );
  }
}
