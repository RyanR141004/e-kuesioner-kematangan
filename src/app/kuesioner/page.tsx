'use client';

import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/components/AuthProvider';
import { INSTRUMEN_PERTANYAAN } from '@/lib/data';
import type { Kelembagaan } from '@/lib/types';
import { getMaturityLevel } from '@/lib/utils';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';

interface SubmitResult {
  transaksi_id: string;
  total_skor: number;
  level_kematangan: string;
  tanggal_submit: string;
  kelembagaan_nama: string;
  periode_tahun: number;
  overwritten: boolean;
}

interface FormValues {
  kelembagaan_id: string;
  periode_tahun: number;
  jawaban: {
    pertanyaan_id: number;
    tingkat_capaian: number;
  }[];
}

const LEVEL_COLORS: Record<number, string> = {
  1: '#ef4444',
  2: '#f97316',
  3: '#eab308',
  4: '#22c55e',
  5: '#3b82f6',
};

const LEVEL_LABELS: Record<number, string> = {
  1: 'Tingkat I (Initial)',
  2: 'Tingkat II (Developing)',
  3: 'Tingkat III (Defined)',
  4: 'Tingkat IV (Managed)',
  5: 'Tingkat V (Optimized)',
};

export default function KuesionerPage() {
  const { profile } = useAuth();
  const router = useRouter();
  const supabase = createClient();
  const [kelembagaanList, setKelembagaanList] = useState<Kelembagaan[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast] = useState<{ type: string; message: string } | null>(null);
  const [pendingData, setPendingData] = useState<FormValues | null>(null);
  const [submitResult, setSubmitResult] = useState<SubmitResult | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [existingSubmit, setExistingSubmit] = useState<{
    tanggal_submit: string;
    total_skor: number | null;
    level_kematangan: string | null;
    milikSendiri: boolean;
  } | null>(null);

  const { register, handleSubmit, watch, setValue } = useForm<FormValues>({
    defaultValues: {
      kelembagaan_id: '',
      periode_tahun: new Date().getFullYear(),
      jawaban: INSTRUMEN_PERTANYAAN.map((q) => ({
        pertanyaan_id: q.id,
        tingkat_capaian: 0,
      })),
    },
  });

  const watchJawaban = watch('jawaban');
  const watchKelembagaan = watch('kelembagaan_id');
  const watchPeriode = watch('periode_tahun');

  // Cek apakah kelembagaan + periode ini sudah pernah disubmit
  useEffect(() => {
    let cancelled = false;
    setExistingSubmit(null);
    if (!watchKelembagaan || !watchPeriode || submitResult) return;

    (async () => {
      const { data } = await supabase
        .from('transaksi_evaluasi')
        .select('opd_id, tanggal_submit, total_skor, level_kematangan')
        .eq('kelembagaan_id', watchKelembagaan)
        .eq('periode_tahun', watchPeriode)
        .order('tanggal_submit', { ascending: false })
        .limit(1);

      if (cancelled || !data || data.length === 0) return;
      const row: any = data[0];
      setExistingSubmit({
        tanggal_submit: row.tanggal_submit,
        total_skor: row.total_skor,
        level_kematangan: row.level_kematangan,
        milikSendiri: row.opd_id === profile?.id,
      });
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchKelembagaan, watchPeriode, profile?.id]);

  const formatTanggal = (iso: string) =>
    new Date(iso).toLocaleString('id-ID', {
      day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });

  // Hitung progress langsung dari watchJawaban (hindari useEffect karena react-hook-form
  // mengembalikan referensi array yang sama saat mutasi field nested)
  const answeredCount = watchJawaban?.filter((j) => Number(j.tingkat_capaian) > 0).length || 0;
  const isAllAnswered = answeredCount === INSTRUMEN_PERTANYAAN.length;
  const progress = Math.round((answeredCount / INSTRUMEN_PERTANYAAN.length) * 100);

  useEffect(() => {
    fetchKelembagaan();
  }, []);

  const fetchKelembagaan = async () => {
    const { data } = await supabase
      .from('kelembagaan')
      .select('*')
      .order('urutan', { ascending: true });
    if (data) setKelembagaanList(data);
    setLoading(false);
  };

  const showToast = (type: string, message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 5000);
  };

  // Step 1: validasi form, lalu tampilkan dialog konfirmasi
  const onSubmit = (data: FormValues) => {
    if (submitResult) return; // sudah tersimpan, cegah submit ganda

    if (!data.kelembagaan_id) {
      showToast('error', 'Silakan pilih Kelembagaan di bagian atas terlebih dahulu');
      document.getElementById('kelembagaan-select')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      document.getElementById('kelembagaan-select')?.focus();
      return;
    }

    for (const j of data.jawaban) {
      if (!j.tingkat_capaian || j.tingkat_capaian === 0) {
        showToast('error', `Silakan pilih tingkat capaian untuk pertanyaan ${j.pertanyaan_id}`);
        return;
      }
    }

    setSubmitError(null);
    setPendingData(data);
  };

  // Step 2: kirim ke server setelah user konfirmasi
  const doSubmit = async () => {
    const data = pendingData;
    if (!data || submitting) return;

    setSubmitting(true);
    setSubmitError(null);

    try {
      // Ambil ID variabel_evaluasi untuk dipetakan ke nomor pertanyaan
      const { data: variabelData, error: variabelError } = await supabase
        .from('variabel_evaluasi')
        .select('id, urutan')
        .order('urutan', { ascending: true });

      if (variabelError) {
        throw new Error('Gagal memuat data variabel evaluasi: ' + variabelError.message);
      }

      const variabelMap = new Map<number, string>();
      variabelData?.forEach((v: any) => {
        variabelMap.set(v.urutan, v.id);
      });

      const missing = data.jawaban.filter((j) => !variabelMap.has(j.pertanyaan_id));
      if (missing.length > 0) {
        throw new Error(
          `Data variabel evaluasi untuk pertanyaan ${missing.map((m) => m.pertanyaan_id).join(', ')} belum tersedia di database. Hubungi admin.`
        );
      }

      const response = await fetch('/api/evaluasi/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kelembagaan_id: data.kelembagaan_id,
          periode_tahun: data.periode_tahun,
          jawaban: data.jawaban.map((j) => ({
            variabel_id: variabelMap.get(j.pertanyaan_id),
            tingkat_capaian: j.tingkat_capaian,
            link_drive_dukung: null,
          })),
        }),
      });

      let result: any = null;
      try {
        result = await response.json();
      } catch {
        throw new Error(`Server tidak merespons dengan benar (HTTP ${response.status}). Silakan coba lagi.`);
      }

      if (!response.ok || !result?.success) {
        throw new Error(result?.error || 'Gagal menyimpan evaluasi');
      }

      const kelembagaanNama =
        kelembagaanList.find((k) => k.id === data.kelembagaan_id)?.nama || '-';

      setPendingData(null);
      setSubmitResult({
        transaksi_id: result.transaksi_id,
        total_skor: Number(result.total_skor),
        level_kematangan: result.level_kematangan,
        tanggal_submit: result.tanggal_submit,
        kelembagaan_nama: kelembagaanNama,
        periode_tahun: data.periode_tahun,
        overwritten: !!result.overwritten,
      });
    } catch (err: any) {
      setPendingData(null);
      setSubmitError(err?.message || 'Terjadi kesalahan saat menyimpan data');
    } finally {
      setSubmitting(false);
    }
  };

  const resultLevel = submitResult ? getMaturityLevel(submitResult.total_skor) : null;
  const pendingKelembagaan = pendingData
    ? kelembagaanList.find((k) => k.id === pendingData.kelembagaan_id)?.nama || '-'
    : '';

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 60 }}>
        <div className="spinner" />
      </div>
    );
  }

  return (
    <div>
      {/* Toast */}
      <AnimatePresence>
        {toast && (
          <motion.div
            className={`toast toast-${toast.type}`}
            initial={{ opacity: 0, x: 100 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 100 }}
          >
            {toast.type === 'success' ? '✅' : '❌'} {toast.message}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal Konfirmasi Submit */}
      {pendingData && (
        <div className="modal-overlay" onClick={() => !submitting && setPendingData(null)}>
          <div className="modal-content" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            {!submitting && (
              <button className="modal-close" onClick={() => setPendingData(null)} aria-label="Tutup">✕</button>
            )}
            <h2 style={{ fontSize: 20, fontWeight: 700, margin: '0 0 8px', color: 'var(--text-primary)' }}>
              Kirim Evaluasi?
            </h2>
            <p style={{ fontSize: 14, color: 'var(--text-secondary)', margin: '0 0 20px', lineHeight: 1.6 }}>
              Pastikan semua jawaban sudah benar dan bukti data dukung sudah diunggah ke folder Drive.
            </p>
            <div style={{
              padding: 16, borderRadius: 12, background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--glass-border)', marginBottom: 24, fontSize: 14,
              display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '8px 16px',
            }}>
              <span style={{ color: 'var(--text-muted)' }}>Kelembagaan</span>
              <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{pendingKelembagaan}</span>
              <span style={{ color: 'var(--text-muted)' }}>Periode</span>
              <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{pendingData.periode_tahun}</span>
              <span style={{ color: 'var(--text-muted)' }}>Jawaban</span>
              <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                {pendingData.jawaban.length} dari {INSTRUMEN_PERTANYAAN.length} pertanyaan
              </span>
            </div>
            {existingSubmit && (
              <div style={{
                padding: 12, borderRadius: 10, marginBottom: 20, fontSize: 13, lineHeight: 1.6,
                background: existingSubmit.milikSendiri ? 'rgba(234,179,8,0.1)' : 'rgba(239,68,68,0.1)',
                border: `1px solid ${existingSubmit.milikSendiri ? 'rgba(234,179,8,0.4)' : 'rgba(239,68,68,0.4)'}`,
                color: existingSubmit.milikSendiri ? '#eab308' : '#ef4444',
              }}>
                {existingSubmit.milikSendiri
                  ? `⚠️ Data periode ini sudah pernah dikirim pada ${formatTanggal(existingSubmit.tanggal_submit)}. Jika dilanjutkan, data lama akan DITIMPA dengan jawaban yang baru.`
                  : '⛔ Kelembagaan ini sudah diisi oleh akun lain untuk periode ini. Pengiriman akan ditolak.'}
              </div>
            )}
            <div style={{ display: 'flex', gap: 12, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button className="btn btn-secondary" onClick={() => setPendingData(null)} disabled={submitting}>
                Periksa Lagi
              </button>
              <button className="btn btn-primary" onClick={doSubmit} disabled={submitting}>
                {submitting ? (
                  <>
                    <span className="spinner" style={{ width: 16, height: 16, borderWidth: 2 }} />
                    Menyimpan...
                  </>
                ) : existingSubmit?.milikSendiri ? (
                  'Ya, Timpa Data Lama'
                ) : (
                  'Ya, Kirim Sekarang'
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Gagal */}
      {submitError && (
        <div className="modal-overlay" onClick={() => setSubmitError(null)}>
          <div className="modal-content" style={{ maxWidth: 480, textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
            <div style={{
              width: 64, height: 64, borderRadius: '50%', margin: '0 auto 16px',
              background: 'rgba(239,68,68,0.15)', color: '#ef4444',
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 30, fontWeight: 700,
            }}>!</div>
            <h2 style={{ fontSize: 20, fontWeight: 700, margin: '0 0 8px', color: 'var(--text-primary)' }}>
              Gagal Menyimpan Evaluasi
            </h2>
            <p style={{ fontSize: 14, color: 'var(--text-secondary)', margin: '0 0 8px', lineHeight: 1.6 }}>
              {submitError}
            </p>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '0 0 24px' }}>
              Jawaban Anda masih tersimpan di form ini dan belum terkirim.
            </p>
            <button className="btn btn-primary" onClick={() => setSubmitError(null)}>
              Kembali ke Form
            </button>
          </div>
        </div>
      )}

      {/* Modal Berhasil */}
      {submitResult && resultLevel && (
        <div className="modal-overlay">
          <motion.div
            className="modal-content"
            style={{ maxWidth: 520, textAlign: 'center' }}
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
          >
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ type: 'spring', stiffness: 260, damping: 18, delay: 0.1 }}
              style={{
                width: 72, height: 72, borderRadius: '50%', margin: '0 auto 16px',
                background: 'rgba(34,197,94,0.15)', color: '#22c55e',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}
            >
              <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            </motion.div>
            <h2 style={{ fontSize: 22, fontWeight: 700, margin: '0 0 6px', color: 'var(--text-primary)' }}>
              Evaluasi Berhasil {submitResult.overwritten ? 'Diperbarui' : 'Disimpan'}
            </h2>
            <p style={{ fontSize: 14, color: 'var(--text-secondary)', margin: '0 0 20px' }}>
              {submitResult.overwritten
                ? 'Data lama untuk periode ini telah ditimpa dengan jawaban terbaru. Proses pengisian selesai.'
                : 'Data kuesioner sudah tersimpan dan proses pengisian selesai.'}
            </p>

            <div style={{
              padding: 20, borderRadius: 14, marginBottom: 16,
              background: `${resultLevel.color}14`, border: `1px solid ${resultLevel.color}55`,
            }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                Total Skor
              </div>
              <div style={{ fontSize: 40, fontWeight: 800, color: resultLevel.color, lineHeight: 1.2 }}>
                {submitResult.total_skor.toFixed(2)}
              </div>
              <div style={{ fontSize: 15, fontWeight: 700, color: resultLevel.color }}>
                {submitResult.level_kematangan}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                {resultLevel.description}
              </div>
            </div>

            <div style={{
              padding: 14, borderRadius: 12, background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--glass-border)', marginBottom: 24, fontSize: 13,
              display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 16px', textAlign: 'left',
            }}>
              <span style={{ color: 'var(--text-muted)' }}>Kelembagaan</span>
              <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{submitResult.kelembagaan_nama}</span>
              <span style={{ color: 'var(--text-muted)' }}>Periode</span>
              <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{submitResult.periode_tahun}</span>
              <span style={{ color: 'var(--text-muted)' }}>Waktu Submit</span>
              <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                {new Date(submitResult.tanggal_submit).toLocaleString('id-ID', {
                  day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
                })}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>Status</span>
              <span style={{ color: '#22c55e', fontWeight: 600 }}>
                {submitResult.overwritten ? 'Terkirim (memperbarui data lama)' : 'Terkirim'}
              </span>
            </div>

            <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
              <button className="btn btn-secondary" onClick={() => router.push('/dashboard/detail')}>
                Lihat Detail Jawaban
              </button>
              <button className="btn btn-primary" onClick={() => router.push('/dashboard')}>
                Ke Dashboard
              </button>
            </div>
          </motion.div>
        </div>
      )}

      <div className="page-header">
        <h1 className="page-title">📝 Kuesioner Evaluasi Kematangan</h1>
        <p className="page-subtitle">
          Permendagri No 99 Tahun 2018 — {profile?.nama_instansi}
        </p>
      </div>

      {/* Progress bar */}
      <div style={{ marginBottom: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
          <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>Progress Pengisian</span>
          <span style={{ fontSize: 13, fontWeight: 700, color: progress === 100 ? '#22c55e' : 'var(--text-secondary)' }}>
            {progress}%
          </span>
        </div>
        <div className="progress-bar">
          <motion.div
            className="progress-fill"
            style={{ background: progress === 100 ? 'linear-gradient(90deg, #22c55e, #16a34a)' : 'linear-gradient(90deg, #6366f1, #8b5cf6)' }}
            animate={{ width: `${progress}%` }}
            transition={{ duration: 0.5, ease: 'easeOut' }}
          />
        </div>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        {/* Identitas Evaluasi */}
        <div className="card" style={{ marginBottom: 24 }}>
          <div className="card-header">
            <div className="card-title">📋 Identitas Evaluasi</div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" htmlFor="kelembagaan-select">Pilih Kelembagaan <span className="form-required">*</span></label>
              <select id="kelembagaan-select" className="form-select" {...register('kelembagaan_id')}>
                <option value="">-- Pilih Kelembagaan --</option>
                {kelembagaanList.map((k) => (
                  <option key={k.id} value={k.id}>{k.nama}</option>
                ))}
              </select>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Periode Tahun</label>
              <select className="form-select" {...register('periode_tahun', { valueAsNumber: true })}>
                {[2024, 2025, 2026, 2027].map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </div>
          </div>
          {existingSubmit && !submitResult && (
            <div style={{
              marginTop: 16, padding: 12, borderRadius: 10, fontSize: 13, lineHeight: 1.6,
              background: existingSubmit.milikSendiri ? 'rgba(234,179,8,0.08)' : 'rgba(239,68,68,0.08)',
              border: `1px solid ${existingSubmit.milikSendiri ? 'rgba(234,179,8,0.35)' : 'rgba(239,68,68,0.35)'}`,
              color: existingSubmit.milikSendiri ? '#eab308' : '#ef4444',
            }}>
              {existingSubmit.milikSendiri
                ? `ℹ️ Anda sudah mengirim evaluasi untuk kelembagaan & periode ini pada ${formatTanggal(existingSubmit.tanggal_submit)}${existingSubmit.total_skor != null ? ` (skor ${Number(existingSubmit.total_skor).toFixed(2)} — ${existingSubmit.level_kematangan})` : ''}. Submit ulang akan menimpa data lama.`
                : '⛔ Kelembagaan ini sudah diisi oleh akun lain untuk periode ini. Hubungi admin jika perlu diubah.'}
            </div>
          )}
        </div>

        {/* Questions */}
        <div style={{ marginBottom: 24 }}>
          <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 16, color: 'var(--text-primary)' }}>
            Instrumen Evaluasi ({INSTRUMEN_PERTANYAAN.length} Pertanyaan)
          </h2>

          {INSTRUMEN_PERTANYAAN.map((pertanyaan, index) => {
            const currentLevel = watchJawaban?.[index]?.tingkat_capaian ?? 0;
            const levelKey = currentLevel.toString() as "1" | "2" | "3" | "4" | "5";
            const selectedKriteria = currentLevel > 0 ? pertanyaan.kriteria[levelKey] : null;

            return (
              <motion.div
                key={pertanyaan.id}
                className="card"
                style={{ marginBottom: 16, position: 'relative' }}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: index * 0.03 }}
              >
                {/* Question header */}
                <div style={{ display: 'flex', gap: 12, marginBottom: 16, alignItems: 'flex-start' }}>
                  <span style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    width: 34, height: 34, borderRadius: 10, flexShrink: 0,
                    background: currentLevel > 0
                      ? `linear-gradient(135deg, ${LEVEL_COLORS[currentLevel]}, ${LEVEL_COLORS[currentLevel]}88)`
                      : 'rgba(100,116,139,0.15)',
                    color: currentLevel > 0 ? 'white' : 'var(--text-muted)',
                    fontSize: 14, fontWeight: 700,
                    transition: 'all 0.3s ease',
                  }}>
                    {pertanyaan.id}
                  </span>
                  <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)', lineHeight: 1.6, margin: 0 }}>
                    {pertanyaan.soal}
                  </h3>
                </div>

                {/* Level selection - Radio buttons */}
                <div style={{ marginBottom: 12 }}>
                  <label className="form-label" style={{ marginBottom: 10 }}>
                    Pilih Tingkat Capaian <span className="form-required">*</span>
                  </label>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {([1, 2, 3, 4, 5] as const).map((level) => {
                      const isSelected = currentLevel === level;
                      const kriteria = pertanyaan.kriteria[level.toString() as "1" | "2" | "3" | "4" | "5"];

                      return (
                        <label
                          key={level}
                          style={{
                            display: 'flex', alignItems: 'flex-start', gap: 12,
                            padding: '12px 16px', borderRadius: 12, cursor: 'pointer',
                            background: isSelected
                              ? `rgba(${level === 1 ? '239,68,68' : level === 2 ? '249,115,22' : level === 3 ? '234,179,8' : level === 4 ? '34,197,94' : '59,130,246'},0.08)`
                              : 'rgba(255,255,255,0.02)',
                            border: `1.5px solid ${isSelected ? LEVEL_COLORS[level] + '60' : 'rgba(255,255,255,0.06)'}`,
                            transition: 'all 0.25s ease',
                          }}
                        >
                          <input
                            type="radio"
                            value={level}
                            checked={isSelected}
                            onChange={() => setValue(`jawaban.${index}.tingkat_capaian`, level)}
                            style={{ marginTop: 3, accentColor: LEVEL_COLORS[level] }}
                          />
                          <div style={{ flex: 1 }}>
                            <div style={{
                              fontWeight: 600, fontSize: 13,
                              color: isSelected ? LEVEL_COLORS[level] : 'var(--text-primary)',
                              display: 'flex', alignItems: 'center', gap: 8,
                            }}>
                              {LEVEL_LABELS[level]}
                              {!kriteria.butuh_bukti && (
                                <span style={{
                                  fontSize: 10, padding: '1px 8px', borderRadius: 4,
                                  background: 'rgba(107,114,128,0.15)', color: 'var(--text-muted)',
                                }}>
                                  Tanpa bukti
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4, lineHeight: 1.6 }}>
                              {kriteria.deskripsi}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* ============================================ */}
                {/* DYNAMIC PANDUAN ALERT + DRIVE LINK + INPUT   */}
                {/* ============================================ */}
                <AnimatePresence>
                  {selectedKriteria && currentLevel > 0 && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.3 }}
                      style={{ overflow: 'hidden' }}
                    >
                      {/* Panduan Alert Box (only if butuh_bukti) */}
                      {selectedKriteria.butuh_bukti && selectedKriteria.panduan && (
                        <div style={{
                          padding: 16, borderRadius: 12, marginBottom: 12,
                          background: 'rgba(59,130,246,0.06)',
                          borderLeft: `3px solid ${LEVEL_COLORS[currentLevel]}`,
                        }}>
                          <div style={{
                            fontSize: 12, fontWeight: 700, marginBottom: 10,
                            color: LEVEL_COLORS[currentLevel],
                            textTransform: 'uppercase', letterSpacing: 0.5,
                          }}>
                            📌 Panduan Data Dukung — {LEVEL_LABELS[currentLevel]}
                          </div>
                          <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.8 }}>
                            {/* Render panduan items as a list */}
                            {selectedKriteria.panduan.split(', ').map((item, i) => (
                              <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 4, alignItems: 'flex-start' }}>
                                <span style={{ color: LEVEL_COLORS[currentLevel], fontSize: 11, marginTop: 2, flexShrink: 0 }}>●</span>
                                <span>{item.trim()}</span>
                              </div>
                            ))}
                          </div>

                          {/* Drive Master Button */}
                          <a
                            href={pertanyaan.link_drive_master}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                              display: 'inline-flex', alignItems: 'center', gap: 8,
                              marginTop: 14, padding: '10px 20px', borderRadius: 10,
                              background: 'linear-gradient(135deg, #6366f1, #8b5cf6)',
                              color: 'white', fontSize: 13, fontWeight: 700,
                              textDecoration: 'none', transition: 'all 0.2s ease',
                              boxShadow: '0 2px 10px rgba(99,102,241,0.25)',
                            }}
                            onMouseOver={(e) => {
                              e.currentTarget.style.transform = 'translateY(-1px)';
                              e.currentTarget.style.boxShadow = '0 4px 20px rgba(99,102,241,0.4)';
                            }}
                            onMouseOut={(e) => {
                              e.currentTarget.style.transform = 'translateY(0)';
                              e.currentTarget.style.boxShadow = '0 2px 10px rgba(99,102,241,0.25)';
                            }}
                          >
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                            </svg>
                            Buka Folder Panduan & Upload Bukti
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                              <path d="M7 17L17 7M7 7h10v10" />
                            </svg>
                          </a>
                        </div>
                      )}

                      {/* No-bukti info (Level 1) */}
                      {!selectedKriteria.butuh_bukti && (
                        <div style={{
                          padding: 12, borderRadius: 10, marginBottom: 12,
                          background: 'rgba(107,114,128,0.08)',
                          border: '1px dashed rgba(107,114,128,0.2)',
                          display: 'flex', alignItems: 'center', gap: 8,
                        }}>
                          <span style={{ fontSize: 16 }}>✓</span>
                          <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                            Level ini tidak memerlukan data dukung.
                          </span>
                        </div>
                      )}


                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            );
          })}
        </div>

        {/* Submit bar */}
        <div className="card" style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          position: 'sticky', bottom: 20, backdropFilter: 'blur(10px)',
          background: 'rgba(26,34,53,0.95)', flexWrap: 'wrap', gap: 16,
          zIndex: 10,
        }}>
          <div>
            <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>
              {isAllAnswered ? '✅ Semua pertanyaan telah dijawab!' : `${answeredCount} dari ${INSTRUMEN_PERTANYAAN.length} pertanyaan dijawab`}
            </p>
            <p style={{ fontSize: 12, color: !watchKelembagaan && isAllAnswered ? '#eab308' : 'var(--text-muted)', margin: '4px 0 0' }}>
              {!watchKelembagaan && isAllAnswered
                ? '⚠️ Pilih Kelembagaan di bagian atas halaman sebelum submit'
                : 'Pastikan semua jawaban dan bukti data dukung sudah benar sebelum submit'}
            </p>
          </div>
          <motion.button
            type="submit"
            className="btn btn-primary btn-lg"
            disabled={submitting || !isAllAnswered || !!submitResult}
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
          >
            {submitting ? (
              <>
                <span className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} />
                Menyimpan...
              </>
            ) : submitResult ? (
              '✅ Sudah Terkirim'
            ) : (
              '✅ Submit Evaluasi'
            )}
          </motion.button>
        </div>
      </form>
    </div>
  );
}
