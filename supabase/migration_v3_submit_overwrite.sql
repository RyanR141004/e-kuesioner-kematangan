-- =====================================================
-- REVISI v3: Submit ulang menimpa data lama
-- Jalankan di Supabase SQL Editor (aman dijalankan berulang kali)
--
-- Aturan:
--   * 1 Kelembagaan + 1 Periode Tahun = 1 data evaluasi.
--   * Jika akun yang sama submit ulang, data lama DITIMPA
--     (skor, level, tanggal submit, dan seluruh detail jawaban diganti).
--   * Jika data tsb sudah diisi oleh akun lain, submit ditolak.
--   * Semua proses berjalan dalam 1 transaksi database (atomik):
--     kalau ada yang gagal, data lama tetap utuh.
-- =====================================================

-- 1. Kolom penanda waktu update (sudah ada di schema awal, dipastikan saja)
ALTER TABLE transaksi_evaluasi ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- 2. Index untuk pencarian kelembagaan + periode
CREATE INDEX IF NOT EXISTS idx_transaksi_kelembagaan_periode
  ON transaksi_evaluasi(kelembagaan_id, periode_tahun);

-- 3. Policy: pemilik boleh menghapus transaksinya sendiri (dipakai untuk rollback)
DROP POLICY IF EXISTS "Users can delete own transaksi" ON transaksi_evaluasi;
CREATE POLICY "Users can delete own transaksi" ON transaksi_evaluasi
  FOR DELETE USING (auth.uid() = opd_id);

-- 4. Function submit (insert baru atau timpa data lama)
CREATE OR REPLACE FUNCTION public.submit_evaluasi(
  p_kelembagaan_id UUID,
  p_periode_tahun INT,
  p_jawaban JSONB  -- [{ "variabel_id": "uuid", "tingkat_capaian": 1..5, "link_drive_dukung": "url" | null }, ...]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_existing RECORD;
  v_transaksi_id UUID;
  v_count INT;
  v_sum INT;
  v_total NUMERIC(4,2);
  v_level TEXT;
  v_overwritten BOOLEAN := FALSE;
  v_tanggal TIMESTAMPTZ := NOW();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sesi login tidak valid. Silakan login ulang.';
  END IF;

  IF p_kelembagaan_id IS NULL OR NOT EXISTS (SELECT 1 FROM kelembagaan WHERE id = p_kelembagaan_id) THEN
    RAISE EXCEPTION 'Kelembagaan tidak ditemukan.';
  END IF;

  IF p_jawaban IS NULL OR jsonb_typeof(p_jawaban) <> 'array' THEN
    RAISE EXCEPTION 'Format jawaban tidak valid.';
  END IF;

  -- Validasi jawaban: 11 variabel unik, semua terdaftar, tingkat 1-5
  SELECT COUNT(*) INTO v_count FROM jsonb_array_elements(p_jawaban);
  IF v_count <> 11 THEN
    RAISE EXCEPTION 'Jawaban harus lengkap untuk 11 pertanyaan (diterima: %).', v_count;
  END IF;

  IF (SELECT COUNT(DISTINCT j->>'variabel_id') FROM jsonb_array_elements(p_jawaban) j) <> 11 THEN
    RAISE EXCEPTION 'Terdapat pertanyaan yang dijawab lebih dari sekali.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_jawaban) j
    WHERE NOT EXISTS (SELECT 1 FROM variabel_evaluasi v WHERE v.id::TEXT = j->>'variabel_id')
  ) THEN
    RAISE EXCEPTION 'Variabel evaluasi tidak dikenali. Hubungi admin.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_jawaban) j
    WHERE (j->>'tingkat_capaian') IS NULL
       OR (j->>'tingkat_capaian')::INT NOT BETWEEN 1 AND 5
  ) THEN
    RAISE EXCEPTION 'Tingkat capaian harus antara 1-5.';
  END IF;

  -- Hitung skor (sama dengan calculateTotalScore & getMaturityLevel di aplikasi)
  SELECT SUM((j->>'tingkat_capaian')::INT) INTO v_sum FROM jsonb_array_elements(p_jawaban) j;
  v_total := ROUND(v_sum::NUMERIC / 11, 2);
  v_level := CASE
    WHEN v_total >= 4.6 THEN 'Level 5 (Optimized)'
    WHEN v_total >= 3.6 THEN 'Level 4 (Managed)'
    WHEN v_total >= 2.6 THEN 'Level 3 (Defined)'
    WHEN v_total >= 1.6 THEN 'Level 2 (Developing)'
    ELSE 'Level 1 (Initial)'
  END;

  -- Kunci kombinasi kelembagaan + periode agar tidak terjadi submit bersamaan
  PERFORM pg_advisory_xact_lock(hashtext(p_kelembagaan_id::TEXT || ':' || p_periode_tahun::TEXT));

  -- Cari data lama (ambil yang terbaru)
  SELECT id, opd_id INTO v_existing
    FROM transaksi_evaluasi
   WHERE kelembagaan_id = p_kelembagaan_id
     AND periode_tahun = p_periode_tahun
   ORDER BY tanggal_submit DESC NULLS LAST, created_at DESC
   LIMIT 1;

  IF FOUND THEN
    IF v_existing.opd_id <> v_uid THEN
      RAISE EXCEPTION 'Kelembagaan ini sudah diisi oleh akun lain untuk periode %. Hubungi admin jika perlu diubah.', p_periode_tahun;
    END IF;

    v_transaksi_id := v_existing.id;
    v_overwritten := TRUE;

    -- Bersihkan duplikat lama milik akun ini (jika dulu sempat tersimpan lebih dari sekali)
    DELETE FROM transaksi_evaluasi
     WHERE kelembagaan_id = p_kelembagaan_id
       AND periode_tahun = p_periode_tahun
       AND opd_id = v_uid
       AND id <> v_transaksi_id;

    UPDATE transaksi_evaluasi
       SET total_skor = v_total,
           level_kematangan = v_level,
           status = 'submitted',
           tanggal_submit = v_tanggal,
           updated_at = v_tanggal
     WHERE id = v_transaksi_id;

    DELETE FROM detail_jawaban WHERE transaksi_id = v_transaksi_id;
  ELSE
    INSERT INTO transaksi_evaluasi (opd_id, kelembagaan_id, periode_tahun, total_skor, level_kematangan, status, tanggal_submit)
    VALUES (v_uid, p_kelembagaan_id, p_periode_tahun, v_total, v_level, 'submitted', v_tanggal)
    RETURNING id INTO v_transaksi_id;
  END IF;

  INSERT INTO detail_jawaban (transaksi_id, variabel_id, tingkat_capaian, link_drive_dukung)
  SELECT v_transaksi_id,
         (j->>'variabel_id')::UUID,
         (j->>'tingkat_capaian')::INT,
         NULLIF(j->>'link_drive_dukung', '')
    FROM jsonb_array_elements(p_jawaban) j;

  RETURN jsonb_build_object(
    'transaksi_id', v_transaksi_id,
    'total_skor', v_total,
    'level_kematangan', v_level,
    'tanggal_submit', v_tanggal,
    'overwritten', v_overwritten
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_evaluasi(UUID, INT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_evaluasi(UUID, INT, JSONB) TO authenticated;

-- 5. (Opsional) Cek data ganda yang sudah ada sebelum aturan ini berlaku
-- SELECT k.nama, t.periode_tahun, COUNT(*) AS jumlah
--   FROM transaksi_evaluasi t JOIN kelembagaan k ON k.id = t.kelembagaan_id
--  GROUP BY k.nama, t.periode_tahun
-- HAVING COUNT(*) > 1;
