# Rancangan API Website Makanan

Dokumen ini menjadi acuan implementasi backend untuk konten website, menu, pembayaran Midtrans, dan serah terima pesanan. Semua endpoint di bawah merupakan usulan kontrak API, belum berarti sudah tersedia di proyek.

## 1. Ruang lingkup dan asumsi

Kebutuhan utama:

1. CRUD banner homepage.
2. CRUD FAQ.
3. Ulasan pelanggan dan moderasi admin.
4. Pengelolaan satu cerita bisnis, termasuk gambar dan paragraf cerita.
5. CRUD menu.
6. Pemesanan, pembayaran Midtrans, penerbitan kode 4 digit setelah pembayaran valid, dan penyelesaian pesanan setelah admin memverifikasi kode saat serah terima.

Asumsi rancangan awal:

- Pelanggan harus login untuk memesan dan melihat kode pengambilan. Admin memiliki role terpisah.
- Pesanan diambil langsung di restoran. Pengiriman, alamat, ongkir, voucher, dan reservasi meja belum termasuk.
- Pembayaran menggunakan Midtrans Snap dengan mata uang IDR.
- Kisah berupa satu resource cerita bisnis dengan gambar opsional dan paragraf teks biasa, sesuai satu editor di frontend.
- Rating berasal dari pelanggan yang sudah menyelesaikan pesanan. Admin mengelola publikasi dan moderasinya.
- Menu memakai status tersedia/tidak tersedia. Pengelolaan jumlah stok belum termasuk MVP.
- Semua batas panjang, masa pembayaran, dan batas percobaan di dokumen ini merupakan nilai awal yang dapat dikonfigurasi backend.

## 2. Konvensi API

Base path: `/api/v1`.

| Akses | Keterangan |
| --- | --- |
| Publik | Tanpa login; hanya konten aktif dan ulasan terpublikasi |
| Pelanggan | Login dan hanya boleh mengakses data miliknya |
| Admin | Login dengan role admin; setiap aksi penting dicatat |
| Midtrans | Webhook tanpa login pengguna; wajib validasi notifikasi provider |

Autentikasi memakai session cookie HttpOnly setelah password dan OTP tervalidasi; kontrak lengkap ada di bagian 3. Jangan mempercayai role atau `customer_id` dari request body. Istilah Pelanggan pada tabel berarti role `customer`; Admin berarti role `admin`.

Aturan umum:

- ID berupa UUID/ULID string; contoh ID pendek di dokumen hanya ilustrasi.
- Waktu disimpan dalam UTC dan dikirim dalam ISO 8601. Frontend menampilkan zona `Asia/Jakarta`.
- Harga berupa integer rupiah, bukan floating point. Contoh `25000` berarti Rp25.000.
- List memakai `page=1&per_page=20`, maksimum `per_page=100`.
- Sort hanya menerima field yang diizinkan, contoh `sort=-created_at`.
- `PATCH` mengubah field yang dikirim saja. Field yang tidak dikirim tetap.
- `DELETE` konten menghapus secara soft delete; data pesanan dan snapshot historis tetap disimpan.
- Properti yang tidak dikenal ditolak agar kesalahan payload mudah terdeteksi.

Contoh respons sukses detail:

```json
{
  "data": { "id": "banner_1", "title": "Menu Spesial" },
  "message": "Data berhasil disimpan"
}
```

Contoh respons list:

```json
{
  "data": [],
  "meta": { "page": 1, "per_page": 20, "total": 0, "total_pages": 0 }
}
```

Contoh error:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Data belum valid",
    "fields": { "price": ["Harga harus lebih besar dari 0"] },
    "request_id": "req_123"
  }
}
```

| HTTP | Penggunaan |
| --- | --- |
| 200 | Baca atau ubah berhasil |
| 201 | Resource baru berhasil dibuat |
| 202 | Operasi eksternal masih diproses/hasilnya belum pasti |
| 204 | Hapus berhasil, tanpa body |
| 400 | Request tidak dapat dibaca |
| 401 / 403 | Belum login / tidak punya hak akses |
| 404 | Data tidak ditemukan; juga untuk akses pelanggan ke pesanan orang lain |
| 409 | Konflik status, data unik, atau idempotency key |
| 422 | Validasi field gagal |
| 429 | Terlalu banyak percobaan; sertakan `Retry-After` |
| 502 / 503 | Layanan pembayaran gagal/sementara tidak tersedia |

## 3. Autentikasi dan otorisasi (wajib MVP)

Autentikasi menggunakan email dan password, dilanjutkan OTP email untuk **setiap login**, baik role `admin` maupun `customer`. Email dipilih karena form registrasi memakai email dan belum memiliki nomor telepon untuk autentikasi. OTP login berbeda dari kode pengambilan pesanan 4 digit.

Kontrak frontend memakai session cookie `HttpOnly`, `Secure` pada production, `SameSite=Lax`, dengan session tersimpan di server. Operasi perubahan data yang memakai cookie wajib dilindungi CSRF dan pemeriksaan origin; frontend mengambil token CSRF melalui mekanisme framework/backend yang dipilih. Tidak menyimpan token autentikasi di localStorage. Session penuh hanya diterbitkan sesudah OTP valid.

| Method | Endpoint | Akses | Fungsi/body |
| --- | --- | --- | --- |
| POST | `/auth/register` | Publik | `name`, `email`, `password`, `password_confirmation`; membuat akun customer, tanpa session login |
| POST | `/auth/login` | Publik | `email`, `password`; setelah kredensial valid, kirim OTP ke email terdaftar dan kembalikan challenge, tanpa session login |
| POST | `/auth/otp/verify` | Challenge login | `challenge_id`, `otp`; validasi OTP, konsumsi challenge, terbitkan cookie session dan identitas/role |
| POST | `/auth/otp/resend` | Challenge login | `challenge_id`; kirim OTP pengganti ke email yang terikat challenge, bukan alamat dari request |
| POST | `/auth/logout` | Login | Cabut session di server dan hapus cookie; `204` |
| GET | `/auth/me` | Login | Identitas pengguna aktif: `id`, `name`, `email`, `role` |

### 3.1 Alur login dan OTP

1. Registrasi selalu menetapkan `role=customer` di server; tolak field `role`. Admin dibuat melalui proses internal terkontrol; tidak ada API publik untuk membuat admin atau mengganti role.
2. Setelah registrasi, arahkan ke login. Login memakai **email**, bukan username; label frontend “Username atau Email” perlu disesuaikan karena model akun belum memiliki username.
3. Kredensial valid menghasilkan `200` dengan contoh respons berikut, tanpa akses endpoint terproteksi:

```json
{
  "data": {
    "challenge_id": "opaque-random-challenge",
    "requires_otp": true,
    "destination_hint": "b***@example.com",
    "expires_in": 300,
    "resend_after": 60
  }
}
```

4. Frontend menampilkan input OTP dan hitung mundur kirim ulang. `POST /auth/otp/verify` menerima `{ "challenge_id": "opaque-random-challenge", "otp": "037219" }`. Sukses `200` mengembalikan `data.user: { id, name, email, role }` dan cookie session. Rotasi session ID saat login; tandai email terverifikasi pada keberhasilan OTP pertama.
5. Redirect berdasarkan role dari server: `admin` ke `/dashboard`, `customer` ke `/menu` atau checkout yang tertunda. Validasi tujuan redirect sebagai path internal yang diizinkan. Redirect tidak menggantikan otorisasi backend.

Aturan OTP/session (nilai awal yang dapat dikonfigurasi):

- OTP berupa string 6 digit termasuk nol awal, dibuat dengan generator acak kriptografis, berlaku 5 menit, sekali pakai, dan terikat akun, challenge acak yang tidak dapat ditebak, serta tujuan `login`.
- Simpan HMAC OTP dengan secret server dan binding challenge; jangan menyimpan OTP plaintext atau mencatat password/OTP/challenge/session ke log. Kirim OTP hanya melalui layanan email backend; jangan sertakan OTP dalam respons API.
- Maksimum 5 kesalahan per challenge; setelah itu challenge dibatalkan dan pengguna harus mengulang login. OTP kedaluwarsa atau terpakai tidak dapat digunakan lagi. Verifikasi paralel hanya boleh membuat satu session melalui operasi atomik.
- Resend paling cepat 60 detik, maksimum 3 kali per challenge; OTP lama langsung tidak berlaku. Resend memulai masa OTP 5 menit yang baru, tetapi umur keseluruhan challenge maksimal 15 menit sejak login password; penghitung kegagalan tidak direset oleh resend.
- Rate limit login, registrasi, verify, dan resend berdasarkan akun serta IP. Challenge bukan session dan tidak boleh dipakai untuk checkout/admin. Jangan menerbitkan challenge yang dapat diverifikasi jika pengiriman email gagal; balas `503 OTP_DELIVERY_UNAVAILABLE` dan minta ulang login.
- Email/password salah atau akun nonaktif memberi pesan generik `401 INVALID_CREDENTIALS`. OTP salah memberi `422 INVALID_OTP`; challenge kedaluwarsa/terpakai/tidak valid memberi `401 OTP_CHALLENGE_INVALID`; batas percobaan/kirim ulang memberi `429` beserta `Retry-After`.
- Session berakhir setelah 30 menit tidak aktif atau maksimum 12 jam sejak login. Logout, penonaktifan akun, atau perubahan role mencabut session terkait. Backend memeriksa status akun dan role terkini pada setiap request.
- Password disimpan dengan hash password adaptif melalui library backend. Validasi registrasi: nama 1–150 karakter, email valid dan unik setelah normalisasi, password 12–128 karakter, konfirmasi harus cocok. Registrasi duplikat memberi respons generik tanpa membocorkan detail akun.

### 3.2 Matriks otorisasi

| Resource/aksi | Publik atau belum lolos OTP | `customer` setelah OTP | `admin` setelah OTP |
| --- | --- | --- | --- |
| Konten aktif/menu/ulasan published | Boleh baca | Boleh baca | Boleh baca |
| Registrasi, login, verify/resend | Sesuai kredensial/challenge dan rate limit | Tidak memberi kenaikan hak akses | Tidak memberi kenaikan hak akses |
| `/auth/me`, `/auth/logout` | Ditolak | Akun sendiri | Akun sendiri |
| `/orders/**`, termasuk rating dan pickup-code | Ditolak | Hanya pesanan sendiri | Ditolak; gunakan endpoint operasional admin |
| `/admin/**`, termasuk upload dan moderasi | Ditolak | Ditolak | Diizinkan sesuai aksi; kode pengambilan tetap tidak ditampilkan |
| Webhook Midtrans | Hanya dengan validasi provider | Tidak memberi hak khusus | Tidak memberi hak khusus |

Backend wajib memasang autentikasi, pemeriksaan role, dan pemeriksaan kepemilikan per resource. `customer_id` berasal dari session; tolak role, pemilik, harga, dan status yang tidak boleh diatur client. Belum login/baru lolos password mendapat `401`; role salah `403`; customer mengakses order orang lain mendapat `404`. Guard halaman frontend hanya membantu navigasi, bukan batas keamanan. Admin tidak boleh mengubah pembayaran menjadi paid atau menyelesaikan pesanan tanpa verifikasi kode.

## 4. Upload gambar

| Method | Endpoint | Akses | Fungsi |
| --- | --- | --- | --- |
| POST | `/admin/uploads` | Admin | Upload `multipart/form-data`: `file`, `purpose` |

`purpose`: `banner`, `story`, atau `menu`. Format awal JPEG, PNG, WebP; maksimum 5 MB. Validasi isi file dan MIME, jangan hanya ekstensi. Server membuat nama file sendiri. SVG tidak termasuk format awal.

Respons upload `201`:

```json
{
  "data": {
    "id": "upload_1",
    "url": "https://cdn.example.com/uploads/banner.webp",
    "mime_type": "image/webp",
    "size_bytes": 125000,
    "width": 1600,
    "height": 700
  }
}
```

Resource lain menyimpan `image_id` dari hasil upload, sementara respons baca menyertakan `image: { id, url, alt }`. Belum ada endpoint hapus upload tersendiri; file yang tidak lagi direferensikan dibersihkan melalui job internal dengan masa tenggang dan pemeriksaan referensi. Mengganti gambar tidak boleh menghapus file yang masih dipakai resource lain.

## 5. CRUD Banner Homepage

| Method | Endpoint | Akses | Fungsi |
| --- | --- | --- | --- |
| GET | `/banners` | Publik | Banner aktif, urut `sort_order` naik |
| GET | `/admin/banners` | Admin | Semua banner, filter `is_active`, pencarian `q` |
| POST | `/admin/banners` | Admin | Membuat banner |
| PATCH | `/admin/banners/{id}` | Admin | Mengubah banner/urutan/status |
| DELETE | `/admin/banners/{id}` | Admin | Menghapus banner |

Body create:

```json
{
  "title": "Makanan Rumahan Favorit",
  "subtitle": "Pesan dan ambil langsung di restoran",
  "image_id": "upload_1",
  "image_alt": "Hidangan makanan rumahan",
  "button_label": "Lihat Menu",
  "button_url": "/menu",
  "sort_order": 1,
  "is_active": true
}
```

`title` wajib maksimal 150 karakter; `image_id` wajib; `subtitle` opsional maksimal 500 karakter; `image_alt` wajib maksimal 200 karakter. `button_label` dan `button_url` harus sama-sama terisi atau sama-sama kosong. URL hanya path internal atau HTTPS yang diizinkan, tidak menerima `javascript:`. `sort_order` integer >= 0, default 0; `is_active` default false.

## 6. CRUD FAQ

| Method | Endpoint | Akses | Fungsi |
| --- | --- | --- | --- |
| GET | `/faqs` | Publik | FAQ aktif berdasarkan `sort_order` |
| GET | `/admin/faqs` | Admin | List, filter `is_active`, pencarian `q` |
| POST | `/admin/faqs` | Admin | Membuat FAQ |
| PATCH | `/admin/faqs/{id}` | Admin | Mengubah FAQ |
| DELETE | `/admin/faqs/{id}` | Admin | Menghapus FAQ |

```json
{
  "question": "Bagaimana cara mengambil pesanan?",
  "answer": "Tunjukkan pesanan dan sampaikan kode pengambilan kepada admin.",
  "sort_order": 1,
  "is_active": true
}
```

`question` wajib maksimal 300 karakter; `answer` wajib maksimal 5000 karakter, teks biasa. `sort_order` integer >= 0, default 0; `is_active` default false.

## 7. Cerita Bisnis Tunggal

| Method | Endpoint | Akses | Fungsi |
| --- | --- | --- | --- |
| GET | `/stories/current` | Publik | Cerita yang dipublikasikan; `data: null` jika belum ada/nonaktif |
| GET | `/admin/story` | Admin | Satu cerita untuk editor, termasuk draft; `data: null` jika belum ada |
| PUT | `/admin/story` | Admin | Membuat/mengganti seluruh cerita tunggal; `201` saat pertama dibuat, berikutnya `200` |

```json
{
  "title": "Kisah Makanan Kami",
  "image_id": "upload_2",
  "image_alt": "Dapur tempat resep keluarga dibuat",
  "paragraphs": ["Perjalanan kami berawal dari resep keluarga."],
  "is_active": true
}
```

`title` wajib maksimal 200 karakter. `paragraphs` wajib berisi 1–30 string berurutan, masing-masing maksimal 5000 karakter; frontend memecah isi textarea berdasarkan paragraf. `image_id` boleh null untuk aksi Hapus Gambar; `image_alt` wajib maksimal 200 karakter jika ada gambar, null jika tidak ada. `is_active` wajib boolean; false menyembunyikan cerita dari publik. `PUT` mengganti seluruh field sehingga frontend wajib mengirim payload lengkap. Database menjamin hanya satu resource cerita. CRUD banyak cerita dan endpoint aktivasi terpisah belum dibutuhkan.

## 8. CRUD Menu

| Method | Endpoint | Akses | Fungsi |
| --- | --- | --- | --- |
| GET | `/menus` | Publik | List menu aktif; filter `category`, `is_available`, `q` |
| GET | `/admin/menus` | Admin | Semua menu; filter `category`, `is_active`, `is_available`, `q` |
| POST | `/admin/menus` | Admin | Membuat menu |
| PATCH | `/admin/menus/{id}` | Admin | Mengubah harga, ketersediaan, dan konten |
| DELETE | `/admin/menus/{id}` | Admin | Soft delete menu |

```json
{
  "name": "Nasi Goreng",
  "description": "Nasi goreng dengan telur dan acar",
  "category": "makanan",
  "price": 25000,
  "image_id": "upload_3",
  "image_alt": "Sepiring nasi goreng",
  "is_available": true,
  "is_active": true,
  "sort_order": 1
}
```

`name` wajib maksimal 150 karakter; `description` opsional maksimal 2000 karakter; `category` awalnya enum `makanan` atau `minuman`; `price` integer > 0; `image_id` dan `image_alt` wajib. `is_available` default true, `is_active` default false, `sort_order` default 0.

Menu aktif tetapi tidak tersedia tetap boleh muncul di publik dengan label habis, tetapi tidak bisa dipesan. Menu nonaktif/dihapus tidak muncul di publik. Harga dan nama menu pada order disimpan sebagai snapshot agar perubahan menu tidak mengubah transaksi lama.

## 9. CRUD Rating / Ulasan

Rancangan awal: satu ulasan per pesanan selesai, menilai pengalaman pesanan secara keseluruhan. Rating per item menu dapat ditambahkan kemudian.

| Method | Endpoint | Akses | Fungsi |
| --- | --- | --- | --- |
| GET | `/ratings` | Publik | Ulasan berstatus `published`, filter `score`, pagination |
| POST | `/orders/{id}/rating` | Pemilik | Membuat ulasan untuk order completed |
| GET | `/admin/ratings` | Admin | Semua ulasan; filter `status`, `score`, `order_id` |
| PATCH | `/admin/ratings/{id}` | Admin | Mengubah `status`, `moderation_reason` |

Body pelanggan:

```json
{ "score": 5, "comment": "Makanannya enak dan pengambilan cepat." }
```

Body moderasi:

```json
{ "status": "published", "moderation_reason": null }
```

`score` integer 1–5; `comment` opsional maksimal 2000 karakter. Status: `pending`, `published`, `hidden`; default `pending`. Alasan wajib saat hidden. Untuk MVP admin menyembunyikan ulasan melalui PATCH, tanpa endpoint hapus terpisah.

Admin tidak membuat ulasan seolah-olah pelanggan atau mengubah skor/komentar pelanggan. MVP rating terdiri dari create oleh pelanggan, read publik/admin, dan moderasi status oleh admin. List admin sudah memuat data yang diperlukan untuk moderasi; ubah/hapus oleh pelanggan serta statistik rating ditunda. Jika yang dimaksud rating adalah testimoni manual dari admin, perlu resource terpisah dengan label sumber testimoni yang jelas.

Terapkan unique constraint pada `order_id`, termasuk ulasan hidden; moderasi tidak membuka kesempatan membuat ulasan kedua. Percobaan kedua menghasilkan `409 RATING_ALREADY_EXISTS`. Respons publik hanya menampilkan nama tampilan, skor, komentar, dan waktu; jangan mengirim email, telepon, atau detail order.

## 10. Model Pesanan dan Pembayaran

Pisahkan status pemenuhan pesanan dari status pembayaran.

### 10.1 Status pesanan (`order_status`)

| Status | Arti | Transisi normal |
| --- | --- | --- |
| `awaiting_payment` | Pesanan dibuat, belum lunas | `paid`, `cancelled`, `expired` |
| `paid` | Pembayaran tervalidasi, kode sudah tersedia | `preparing` |
| `preparing` | Sedang disiapkan admin | `ready` |
| `ready` | Siap diserahkan ke pelanggan | `completed` melalui verifikasi kode |
| `completed` | Pesanan diserahkan dan kode terverifikasi | Terminal untuk pemenuhan |
| `cancelled` | Dibatalkan sebelum pembayaran | Terminal normal |
| `expired` | Batas pembayaran berakhir dan provider memastikan tidak terbayar | Terminal normal |

Urutan MVP: `awaiting_payment → paid → preparing → ready → completed`. Admin tidak boleh mengubah langsung ke completed melalui endpoint status biasa.

### 10.2 Status pembayaran lokal (`payment_status`)

`unpaid`, `pending`, `paid`, `failed`, `expired`, `cancelled`, `partially_refunded`, `refunded`, `disputed`.

Simpan juga `provider_status` mentah untuk investigasi. Order memiliki banyak payment attempt historis tetapi paling banyak satu attempt aktif. Pada MVP pelanggan tidak dapat membuat attempt baru untuk order yang attempt-nya terminal; buat order baru. Jangan membuat tagihan ganda saat request diulang.

### 10.3 Data minimum

| Resource | Field utama |
| --- | --- |
| Order | `id`, `order_number`, `customer_id`, `customer_name`, `customer_phone`, `notes`, `order_status`, `payment_status`, `subtotal`, `tax_amount`, `service_fee`, `total`, `currency`, `payment_expires_at`, timestamps |
| Order item | `id`, `order_id`, `menu_id`, `menu_name`, `unit_price`, `quantity`, `line_total`, `notes` |
| Payment attempt | `id`, `order_id`, `provider_order_id` unik, `provider_transaction_id`, `snap_token`, `redirect_url`, `provider_status`, `fraud_status`, `amount`, `paid_at`, `last_synced_at` |
| Pickup verification | `order_id` unik, kode terenkripsi untuk ditampilkan kembali ke pemilik, HMAC kode untuk pembandingan, `failed_attempts`, `locked_until`, `used_at`, `verified_by` |
| Audit/status history | `order_id`, status sebelum/sesudah, aktor, alasan, waktu, `request_id` |
| Webhook inbox | provider transaction/order ID, status, waktu provider, fingerprint event, hasil pemrosesan, waktu diterima |

Kode, Snap token, server key, dan data sensitif tidak masuk log biasa. Kunci enkripsi dan HMAC disimpan di pengelola secret, terpisah dari database.

## 11. Endpoint Pemesanan Pelanggan

| Method | Endpoint | Fungsi |
| --- | --- | --- |
| POST | `/orders/quote` | Validasi menu dan hitung total terkini tanpa membuat order |
| POST | `/orders` | Membuat order dan snapshot item; wajib `Idempotency-Key` |
| GET | `/orders` | Riwayat milik pelanggan; filter `order_status`, `payment_status` |
| GET | `/orders/{id}` | Detail milik pelanggan, item, total, status, dan waktu |
| POST | `/orders/{id}/payment` | Membuat/mengembalikan sesi Snap yang sama; wajib `Idempotency-Key` |
| POST | `/orders/{id}/payment/sync` | Meminta backend memeriksa status Midtrans; rate limited |
| POST | `/orders/{id}/cancel` | Membatalkan order belum lunas secara terkoordinasi dengan provider |
| GET | `/orders/{id}/pickup-code` | Kode hanya untuk pemilik setelah lunas dan sebelum completed |

Semua endpoint pada bagian ini memerlukan role `customer`, login yang telah lolos OTP, dan pemeriksaan kepemilikan. `GET /orders/{id}` juga memuat `payment: { id, status, redirect_url, expires_at, initialization_pending }` jika ada attempt; URL hanya tersedia untuk sesi yang masih dapat dilanjutkan. Ini menggantikan endpoint GET payment terpisah. Kode pengambilan tetap melalui endpoint khusus tanpa cache.

### 11.1 Quote dan create order

Body quote/create:

```json
{
  "items": [
    { "menu_id": "menu_1", "quantity": 2, "notes": "Tidak pedas" },
    { "menu_id": "menu_2", "quantity": 1, "notes": "Es sedikit" }
  ],
  "customer_name": "Bena",
  "customer_phone": "081234567890",
  "notes": "Akan diambil langsung"
}
```

`items` wajib 1–50 item; jumlah integer 1–99 per item; ID menu tidak boleh duplikat (gabungkan kuantitas di frontend). Catatan per item maksimal 300 karakter, catatan order maksimal 1000 karakter. Nama dan telepon wajib pada create, opsional pada quote. Validasi telepon 8–15 digit dengan awalan `+` opsional; normalisasi format penyimpanan.

Backend mengambil harga dari database dan menolak menu nonaktif/habis. Jangan menerima harga, total, user ID, atau status dari frontend. Untuk MVP pajak dan biaya layanan bernilai 0; jika ditambahkan, aturan dan pembulatannya harus terpusat di backend.

`line_total = unit_price × quantity`; `subtotal = jumlah line_total`; `total = subtotal + tax_amount + service_fee`.

Quote mengembalikan rincian harga dengan struktur item/total yang sama seperti order, tanpa ID order. Quote tidak mengunci harga. Saat create, backend menghitung ulang; bila harga berubah, frontend harus menampilkan total terbaru sebelum pelanggan melanjutkan pembayaran.

Respons create `201`:

```json
{
  "data": {
    "id": "order_1",
    "order_number": "ORD-20261124-0001",
    "order_status": "awaiting_payment",
    "payment_status": "unpaid",
    "currency": "IDR",
    "items": [
      { "menu_id": "menu_1", "menu_name": "Nasi Goreng", "unit_price": 25000, "quantity": 2, "line_total": 50000, "notes": "Tidak pedas" },
      { "menu_id": "menu_2", "menu_name": "Es Teh", "unit_price": 5000, "quantity": 1, "line_total": 5000, "notes": "Es sedikit" }
    ],
    "subtotal": 55000,
    "tax_amount": 0,
    "service_fee": 0,
    "total": 55000,
    "payment_expires_at": "2026-11-24T06:30:00Z"
  }
}
```

Masa pembayaran awal 30 menit sejak create; atur expiry Snap agar selaras dengan sisa masa tersebut dan metode pembayaran yang didukung. Sebelum membuat sesi pembayaran, validasi kembali ketersediaan menu. Harga snapshot order tidak berubah; jika order sudah tidak dapat dipenuhi, jangan buat sesi baru.

### 11.2 Membuka pembayaran Midtrans

`POST /orders/{id}/payment`, body `{}`. Backend membuat transaksi Snap dengan `provider_order_id` unik per attempt, `gross_amount` dari total order, `item_details`, serta detail pelanggan yang diperlukan. Panggilan Midtrans dilakukan dari server.

Respons `201` untuk sesi baru atau `200` untuk sesi yang sudah ada:

```json
{
  "data": {
    "order_id": "order_1",
    "payment_id": "payment_1",
    "provider": "midtrans",
    "snap_token": "token-dari-midtrans",
    "redirect_url": "https://app.sandbox.midtrans.com/snap/v2/vtweb/example",
    "payment_status": "pending",
    "expires_at": "2026-11-24T06:30:00Z"
  }
}
```

Frontend membuka Snap menggunakan token atau mengarahkan ke redirect URL. Callback sukses dari browser hanya memicu refresh/sync; tidak boleh menetapkan status paid atau membuat kode.

Jika request ke Midtrans timeout, simpan attempt sebagai hasil belum pasti dan balas `202 PAYMENT_INITIALIZING` dengan `payment_id` serta instruksi polling. Rekonsiliasi attempt yang sama; jangan membuat provider order baru sebelum hasil attempt lama jelas. Get Status dapat belum menemukan transaksi Snap saat pelanggan belum memilih metode; ini bukan bukti transaksi gagal.

### 11.3 Idempotency

Untuk create order dan create payment, simpan kombinasi pengguna, endpoint/resource, key, hash body, serta hasil operasi sekurangnya 24 jam. Key yang sama dengan payload sama mengembalikan resource/hasil yang sama; payload berbeda menghasilkan `409 IDEMPOTENCY_CONFLICT`. Request paralel dengan key sama harus terserialisasi. Unique constraint/lock order tetap mencegah dua sesi aktif meskipun client mengirim key berbeda.

### 11.4 Pembatalan dan expiry

Pelanggan hanya boleh membatalkan sebelum lunas. Jika belum ada attempt, pembatalan lokal dapat langsung dilakukan. Jika ada transaksi provider, periksa status dan ajukan cancel/expire sesuai dukungan metode; jangan menyatakan berhasil sebelum hasilnya pasti. Hasil belum pasti mengembalikan `202`, dengan `cancellation_pending: true` pada detail order, lalu diselesaikan worker. Bila ternyata sudah paid, tolak pembatalan dengan `409 ORDER_ALREADY_PAID`.

Worker expiry juga wajib memeriksa provider sebelum menutup order. Dana yang sudah diterima tidak boleh hilang dari pencatatan hanya karena jam lokal melewati deadline.

## 12. Webhook dan Validasi Midtrans

| Method | Endpoint | Akses | Fungsi |
| --- | --- | --- | --- |
| POST | `/payments/midtrans/notifications` | Midtrans | Menerima HTTP notification pembayaran |

Payload menggunakan kontrak asli Midtrans, bukan envelope API aplikasi. Field relevan antara lain `order_id`, `transaction_id`, `transaction_status`, `fraud_status`, `status_code`, `gross_amount`, `signature_key`.

Proses wajib:

1. Validasi signature sesuai produk/config Midtrans yang dipakai. Untuk notifikasi Snap klasik yang dirujuk dokumen ini, verifikasi SHA-512 gabungan string `order_id + status_code + gross_amount + ServerKey`; pertahankan representasi string `gross_amount` ketika menghitung signature. Cocokkan secara constant-time. Jika akun memakai skema kunci lain, ikuti dokumentasi konfigurasi akun tersebut.
2. Cocokkan `order_id` provider ke payment attempt tersimpan. Cocokkan nominal secara decimal exact dengan total tersimpan dan periksa mata uang IDR jika dikirim. Nilai callback tidak boleh mengganti total order.
3. Ambil Get Status dari Midtrans melalui backend untuk memastikan status terkini sebelum perubahan yang berdampak pada dana. Jika provider tidak tersedia, simpan event secara durable dan retry di worker; jangan menerbitkan kode dahulu.
4. Simpan inbox event dan proses secara idempotent. Notifikasi duplikat tidak boleh menggandakan kode, pendapatan, atau transisi.
5. Gunakan lock payment/order dan transaksi database saat menerapkan status serta membuat kode. Simpan perubahan dan audit bersama.
6. Balas HTTP 200 setelah event berhasil diproses atau tersimpan durable untuk diproses worker. Bila penyimpanan gagal, balas 5xx agar provider dapat retry. Signature invalid mendapat 403. Event valid dengan order tak dikenal dicatat untuk rekonsiliasi dan tidak membuat order baru.

Pemetaan awal status provider:

| Status Midtrans | Status lokal / tindakan |
| --- | --- |
| `pending` | `pending`; order tetap awaiting_payment |
| `settlement` | `paid` setelah verifikasi |
| `capture` | `paid` hanya bila `fraud_status=accept`; status challenge/missing perlu verifikasi lanjutan dan belum menerbitkan kode |
| `deny`, `failure` | `failed`; order dibatalkan bila memang belum pernah lunas |
| `cancel` | `cancelled`; order cancelled bila belum lunas |
| `expire` | `expired`; order expired bila belum lunas |
| `authorize` | Belum dianggap lunas untuk alur ini |
| `partial_refund` | `partially_refunded`; rekam nominal refund dan perlu penanganan admin |
| `refund` | `refunded`; blokir pengambilan bila belum diserahkan |
| `chargeback`, `partial_chargeback` | `disputed`; tandai penanganan admin dan blokir pengambilan yang belum selesai |

Jika `fraud_status` dikirim, keberhasilan pembayaran harus konsisten dengan penerimaan fraud provider. Status tak dikenal masuk antrean pemeriksaan dan tidak menerbitkan kode.

Notifikasi terlambat atau tidak berurutan tidak boleh menurunkan paid menjadi pending/expired. Gunakan status terkini provider dan riwayat transisi. Jika pembayaran terkonfirmasi setelah order cancelled/expired, catat pembayaran paid tetapi tandai `requires_review=true`, jangan otomatis proses makanan atau keluarkan kode sampai admin merekonsiliasi. Kasus pembayaran ganda juga masuk review dan hanya satu pembayaran dipakai memenuhi order.

Refund/dispute tidak menghapus histori serah terima: order yang sudah completed tetap completed pada sisi pemenuhan, dengan payment_status terbaru. Order belum completed dengan refund/dispute diblokir dari verifikasi kode dan ditangani admin. Refund otomatis dan API refund belum termasuk MVP; rekonsiliasi perubahan yang terjadi di Midtrans tetap wajib.

## 13. Kode 4 Digit dan Konfirmasi Serah Terima

### 13.1 Penerbitan dan tampilan kode

- Buat kode hanya ketika backend sudah memvalidasi pembayaran paid dan order tidak dalam review.
- Format string tepat 4 digit, termasuk nol awal; contoh `"0372"`. Gunakan generator acak kriptografis, bukan urutan nomor order.
- Kode dibuat sekali dalam transaksi database yang sama dengan perubahan paid; webhook berulang tidak mengganti kode.
- Kode melekat pada order, tidak harus unik secara global. Admin wajib membuka/memilih order terlebih dahulu lalu memasukkan kode; pencarian order menggunakan kode saja tidak disediakan.
- Kode ditampilkan pada detail pembayaran berhasil melalui endpoint khusus pemilik, bukan dari callback Snap. Respons kode diberi `Cache-Control: no-store`.
- Backend menyimpan kode terenkripsi agar dapat ditampilkan lagi kepada pemilik, serta HMAC terikat order untuk validasi. Jangan memakai hash biasa untuk ruang kode yang hanya 10.000 kemungkinan.
- Admin tidak menerima kode lewat endpoint detail, list, log, atau ekspor. Pelanggan menyampaikan kode saat pengambilan.
- Kode hanya berlaku untuk order paid/preparing/ready yang belum selesai, tidak refunded/disputed, tidak dalam review. Pada MVP kode tidak memiliki expiry terpisah; order lama yang belum diambil masuk penanganan admin, bukan otomatis dianggap diserahkan.

Respons `GET /orders/{id}/pickup-code`:

```json
{
  "data": {
    "order_id": "order_1",
    "order_number": "ORD-20261124-0001",
    "pickup_code": "0372",
    "order_status": "ready"
  }
}
```

Sebelum paid: `409 PAYMENT_NOT_PAID`. Setelah completed: `409 PICKUP_CODE_ALREADY_USED`. Saat refund/dispute/review: `409 PICKUP_BLOCKED`. Saat kode terkunci akibat percobaan salah, pelanggan tetap dapat melihat kode tetapi konfirmasi admin menunggu lock selesai.

### 13.2 Endpoint operasional admin

| Method | Endpoint | Fungsi |
| --- | --- | --- |
| GET | `/admin/orders` | List; filter `order_status`, `payment_status`, `requires_review`, rentang tanggal, `q` nomor order/nama |
| GET | `/admin/orders/{id}` | Detail pelanggan, item, status pembayaran, histori; tanpa kode |
| PATCH | `/admin/orders/{id}/status` | Transisi paid → preparing atau preparing → ready |
| POST | `/admin/orders/{id}/complete` | Verifikasi kode dan tandai serah terima completed secara atomik |
| POST | `/admin/orders/{id}/payment/sync` | Sinkronisasi provider untuk penanganan masalah; rate limited dan diaudit |

Body update status:

```json
{ "order_status": "preparing" }
```

Body complete:

```json
{ "pickup_code": "0372" }
```

Syarat complete: role admin, order `ready`, pembayaran `paid`, tidak dalam review, kode cocok, belum digunakan, dan tidak terkunci. Body kode wajib string sesuai regex `^[0-9]{4}$`.

Jika benar, lakukan satu transaksi database dengan row lock: validasi kondisi, ubah order ke completed, isi `completed_at`, `completed_by`, `used_at`, dan catat audit. Konfirmasi paralel hanya boleh menghasilkan satu kejadian serah terima.

Respons sukses:

```json
{
  "data": {
    "id": "order_1",
    "order_status": "completed",
    "payment_status": "paid",
    "completed_at": "2026-11-24T06:45:00Z"
  },
  "message": "Kode valid. Serah terima pesanan berhasil dikonfirmasi."
}
```

| Kondisi | Respons |
| --- | --- |
| Format kode salah | `422 VALIDATION_ERROR` |
| Kode tidak cocok | `422 INVALID_PICKUP_CODE`; tambahkan penghitung percobaan |
| Order belum ready | `409 ORDER_NOT_READY` |
| Pembayaran belum paid | `409 PAYMENT_NOT_PAID` |
| Sudah completed | `200` dengan hasil completed sebelumnya, tanpa audit serah terima baru |
| Dalam review/refund/dispute | `409 PICKUP_BLOCKED` |
| Terlalu banyak percobaan | `429 PICKUP_CODE_LOCKED` dan `Retry-After` |

Batas awal: 5 kesalahan per order dalam 15 menit, lalu kunci 15 menit; reset penghitung setelah masa lock lewat. Tambahkan batas per akun admin dan IP agar mengganti order tidak melewati proteksi. Percobaan gagal dicatat tanpa menyimpan isi kode. Tidak ada endpoint bypass completed atau reset kode pada MVP; kasus kode hilang ditangani lewat akses akun pelanggan dan prosedur support yang diaudit.

## 14. Alur dari Awal sampai Selesai

1. Pelanggan membaca menu melalui `GET /menus`, lalu memilih item dan jumlah. Keranjang awal boleh disimpan di frontend; CRUD cart server belum diperlukan.
2. Pelanggan login dengan email/password lalu memverifikasi OTP email hingga session diterbitkan. Frontend memanggil quote dan menampilkan rincian harga.
3. Pelanggan menyetujui rincian, lalu frontend membuat order dengan idempotency key.
4. Frontend menampilkan total snapshot order, lalu meminta sesi pembayaran Midtrans dengan key tersendiri.
5. Pelanggan membayar melalui Snap. Menutup popup tidak berarti pembayaran dibatalkan.
6. Midtrans mengirim webhook. Backend memverifikasi dan menyimpan pembayaran valid, mengubah order ke paid, lalu membuat kode satu kali.
7. Frontend memuat ulang detail order. Selama pending, polling detail setiap sekitar 5 detik dan hentikan saat terminal atau halaman ditutup. Jika belum sinkron, tampilkan “Pembayaran sedang diverifikasi” dan sediakan sync yang dibatasi server.
8. Setelah paid, pelanggan dapat melihat kode 4 digit. Admin melihat order masuk tanpa melihat kode.
9. Admin mengubah status ke preparing lalu ready.
10. Saat pengambilan, pelanggan menyampaikan nomor pesanan dan kode. Admin memilih order tersebut, mencocokkan barang, lalu memasukkan kode melalui endpoint complete pada saat serah terima.
11. Backend memverifikasi kode dan menandai completed. Pelanggan melihat pesanan selesai dan dapat memberi rating.

## 15. Pemangkasan API berdasarkan frontend saat ini

Halaman yang ditinjau: `src/app/(public)/{login,register,menu,tentang-kami,hubungin-kami}`, `src/app/(admin)/{dashboard,banner,faq,story,edit-menu,rating}`, dan komponen `src/components/home/`. Tampilan saat ini masih memakai data statis; daftar ini merupakan kontrak backend yang akan diintegrasikan.

| API/fitur yang ditunda atau digabung | Alasan/pengganti untuk MVP |
| --- | --- |
| Detail banner, FAQ, menu admin | Form edit mengambil field lengkap dari list admin; tidak ada layar detail tersendiri |
| Detail menu publik | Kartu menu menampilkan informasi; `GET /menus` mengirim field yang diperlukan |
| CRUD banyak cerita | Satu editor bisnis; diganti GET/PUT `/admin/story` |
| Hapus upload manual | Job internal membersihkan file tanpa referensi; aksi hapus gambar cukup melepas `image_id` |
| Statistik dan CRUD ulasan milik customer | Belum ada layar pengelolaan ulasan; pertahankan create setelah completed, list, serta moderasi published/hidden |
| Hapus ulasan admin | Moderasi hidden cukup untuk menyembunyikan konten dan menjaga jejak audit |
| GET payment tersendiri | Digabung ke detail order; create/reuse sesi, sync, dan webhook tetap ada |
| `/admin/dashboard/summary` | Dashboard saat ini hanya sapaan, belum menampilkan statistik |
| CRUD cart, profil, manajemen user/role, refresh token | Belum ada kebutuhan UI; keranjang lokal, role dikelola internal, autentikasi memakai session |
| API kontak/inbox, delivery, voucher, reservasi, stok kuantitatif | Belum termasuk transaksi MVP; tombol kontak sekarang belum terhubung ke layanan pengiriman pesan |

**Tetap wajib meskipun layar transaksi belum tersedia:** quote, create/list/detail order, create/reuse pembayaran Snap, sync customer/admin, cancel, webhook, rekonsiliasi/expiry, kode pengambilan, list/detail/status/complete admin, dan create rating setelah pesanan selesai. Fitur ini menopang alur pemesanan yang disebut FAQ dan kebutuhan transaksi proyek.

List admin banner/FAQ/menu/rating harus mengirim seluruh field editor agar endpoint detail yang dipangkas tidak diperlukan. Untuk melihat review milik sendiri dan mencegah form ganda, detail order menyertakan `rating: { id, score, comment, status }` atau null, hanya untuk pemiliknya.

Kesenjangan frontend yang perlu dikerjakan saat integrasi: form login/register yang benar-benar memanggil API, tahap verifikasi OTP dan resend, guard role, checkout/pembayaran, riwayat/detail order, tampilan kode, serta panel operasional pesanan admin. Halaman rating admin saat ini memiliki form testimoni manual; sesuaikan menjadi moderasi ulasan customer, karena admin tidak boleh membuat ulasan atas nama pelanggan. Tidak ada perubahan kode frontend dalam dokumen ini.

## 16. Aturan Data dan Keandalan

- Simpan timestamps dan audit aktor pada perubahan konten, moderasi, status pesanan, dan konfirmasi serah terima.
- Order item tetap menyimpan snapshot saat menu dihapus; jangan cascade delete histori transaksi.
- Webhook inbox, payment attempt, pickup verification, dan order number memiliki constraint unik yang sesuai. Jangan hanya mengandalkan pemeriksaan aplikasi sebelum insert.
- Jalankan worker rekonsiliasi untuk payment pending, hasil request belum pasti, cancel/expiry tertunda, dan notifikasi gagal diproses. Gunakan retry dengan backoff dan antrean penanganan kegagalan permanen.
- Bedakan environment sandbox dan production beserta server key, client key, endpoint, dan provider order ID. Server key tidak pernah dikirim ke frontend.
- Gunakan HTTPS pada webhook dan aplikasi production. Respons API sensitif tidak boleh disimpan cache publik.
- Jangan sediakan pengubahan nominal, payment_status paid, atau completed secara bebas dari frontend/admin. Perubahan dana berasal dari verifikasi provider; completed berasal dari verifikasi kode.

## 17. Skenario Penerimaan untuk Backend dan QA

| Skenario | Hasil yang harus terjadi |
| --- | --- |
| CRUD setiap konten | Validasi berjalan; publik hanya menerima konten aktif/published; gambar dan urutan benar |
| Simpan cerita bersamaan | Tetap satu resource cerita; tidak membuat cerita duplikat |
| Password benar tetapi OTP belum valid | Tidak ada session penuh; endpoint customer/admin tetap 401 |
| OTP salah/kedaluwarsa/terpakai atau resend | Ditolak sesuai kontrak; OTP lama tidak valid setelah resend; batas percobaan tetap berlaku |
| Verifikasi OTP paralel | Challenge hanya dikonsumsi sekali dan hanya satu session diterbitkan |
| Customer membuka endpoint admin atau mengirim role saat daftar | 403 untuk akses admin; field role ditolak dan tidak pernah membuat admin |
| Logout/session kedaluwarsa/akun nonaktif | Session tidak bisa dipakai lagi |
| Hapus menu yang pernah dipesan | Menu hilang dari publik; snapshot order tetap terbaca |
| Manipulasi harga/user ID dari frontend | Ditolak/tidak dipakai; total dan pemilik berasal dari server |
| Request order/payment diulang atau paralel | Satu order untuk key sama dan paling banyak satu attempt aktif |
| Midtrans timeout | Tidak membuat tagihan kedua; attempt direkonsiliasi |
| Callback browser mengaku sukses tanpa verifikasi | Order tetap belum paid dan belum memiliki kode |
| Webhook valid dikirim berulang/tidak berurutan | Tidak ada kode ganda atau penurunan paid ke pending |
| Signature/nominal tidak cocok | Tidak menandai paid; kejadian dapat ditelusuri |
| Get Status Snap belum menemukan transaksi | Tidak langsung dianggap gagal; lanjut rekonsiliasi |
| Expiry/cancel bersamaan dengan pembayaran | Dana tetap tercatat; konflik masuk review, tidak diam-diam dibuang |
| Pelanggan membuka order orang lain | 404, tidak membocorkan kode atau data pribadi |
| Kode dengan nol awal | `"0372"` disimpan/diproses sebagai string |
| Kode benar pada order belum ready | Ditolak tanpa menyelesaikan order |
| Kode salah lima kali | Konfirmasi terkunci; percobaan berikutnya 429 |
| Konfirmasi kode benar secara paralel | Satu transisi completed dan satu audit serah terima |
| Refund/dispute sebelum pengambilan | Konfirmasi kode diblokir |
| Rating sebelum completed atau ulasan kedua | Ditolak; agregat publik hanya menghitung published |

## 18. Keputusan Produk yang Masih Perlu Ditetapkan

Implementasi awal dapat mengikuti asumsi dokumen ini. Sebelum production, pastikan keputusan berikut:

1. Apakah rating menilai order keseluruhan atau masing-masing menu? Apakah yang dimaksud justru testimoni manual admin?
2. MVP memakai satu cerita bisnis; banyak cerita baru ditambahkan jika nanti ada halaman daftar/detailnya.
3. Apakah pemesanan mendukung tamu, delivery, meja, atau jadwal pengambilan?
4. Apakah perlu stok kuantitatif? Jika ya, tambahkan reservasi stok dan pelepasannya saat gagal/expired secara atomik sebelum membuka pemesanan.
5. Berapa pajak/biaya layanan, masa pembayaran, jam operasional, dan batas pesanan yang belum diambil?
6. Bagaimana prosedur refund, pesanan terlambat terbayar, kode tidak bisa diakses, serta penanganan kasus review? Pada MVP kasus review diblokir dari serah terima sampai diselesaikan secara terkontrol; endpoint resolusi khusus belum didefinisikan.
7. Apakah admin boleh langsung menyerahkan dari paid? Dokumen ini mewajibkan preparing dan ready agar alur jelas.

## 19. Referensi Midtrans

Gunakan dokumentasi resmi dan SDK sesuai produk serta konfigurasi akun yang dipakai. Detail provider harus diverifikasi lagi saat integrasi sandbox.

- [Snap Integration Guide](https://docs.midtrans.com/docs/snap-snap-integration-guide) — pembuatan sesi dan integrasi frontend/backend.
- [HTTP(S) Notification / Webhooks](https://docs.midtrans.com/docs/https-notification-webhooks) — validasi notifikasi, signature, dan penanganan status.
- [Get Transaction Status](https://docs.midtrans.com/reference/get-transaction-status) — pemeriksaan status provider dari server.
- [Get Status API Requests](https://docs.midtrans.com/docs/get-status-api-requests) — interpretasi status dan keterbatasan pemeriksaan sesi Snap awal.

Aturan keamanan kode, lifecycle order, endpoint aplikasi, batas validasi, dan asumsi produk merupakan usulan rancangan proyek ini; bukan ketentuan dari Midtrans.
