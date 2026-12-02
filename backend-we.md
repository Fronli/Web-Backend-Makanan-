# Backend API — Referensi Frontend

Panduan integrasi frontend ke backend. Semua endpoint yang terdaftar di sini **sudah berjalan** dan sudah diuji.

Terakhir diperbarui: 45 endpoint (Auth, Upload, Banner, FAQ, Cerita, Menu, Rating, Order, Payment QRIS, Webhook, Admin Order).

---

## 1. Setup Dasar

| Item | Nilai |
| --- | --- |
| Base URL | `http://localhost:5000/api/v1` |
| Port | dari `.env` (`PORT`), default proyek ini `5000` |
| Content-Type | `application/json` (kecuali upload: `multipart/form-data`) |
| Auth | **Session cookie** `session_token` (HttpOnly), bukan Bearer token |
| File gambar | `http://localhost:5000/uploads/<purpose>/<uuid>.webp` |

### 1.1 Wajib: kirim cookie di setiap request

Login menerbitkan cookie HttpOnly yang **tidak bisa dibaca JavaScript**. Browser akan mengirimnya otomatis hanya jika kamu memakai `credentials: 'include'`.

```js
// fetch
const res = await fetch(`${BASE}/orders`, {
  credentials: 'include',
});

// axios
axios.defaults.withCredentials = true;
```

### 1.2 CORS

Backend hanya mengizinkan origin dari `FRONTEND_URL`. Kalau frontend jalan di port lain, minta backend mengganti `FRONTEND_URL` di `.env`, misalnya:

```
FRONTEND_URL=http://localhost:3000
```

Tanpa ini, browser akan memblokir request dengan error CORS.

### 1.3 ⚠️ Format respons TIDAK seragam

Ini penting agar kamu tidak bingung saat parsing.

**Modul Auth, Upload, Banner** memakai:

```json
{ "success": true, "message": "...", "data": {} }
```

**Modul FAQ, Cerita, Menu, Rating, Order, Payment, Admin Order** memakai:

```json
{ "data": {}, "message": "..." }
```

Error modul baru:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Data belum valid", "fields": { "title": ["Judul wajib diisi."] } } }
```

Error modul lama:

```json
{ "success": false, "message": "..." }
```

**Saran:** buat helper `unwrap()` di frontend yang menangani keduanya (lihat bagian 14).

### 1.4 Pagination

Semua list memakai query yang sama:

| Query | Default | Maks |
| --- | --- | --- |
| `page` | 1 | — |
| `per_page` | 20 | 100 |

Respons list:

```json
{
  "data": [],
  "meta": { "page": 1, "per_page": 20, "total": 0, "total_pages": 0 }
}
```

### 1.5 Kode status

| HTTP | Arti |
| --- | --- |
| 200 | Berhasil |
| 201 | Resource dibuat |
| 202 | Diproses, hasil belum pasti (pembayaran) |
| 204 | Hapus berhasil, tanpa body |
| 400 | Body tidak terbaca |
| 401 | Belum login |
| 403 | Role tidak sesuai |
| 404 | Tidak ditemukan (atau bukan milikmu) |
| 409 | Konflik status |
| 413 | File terlalu besar |
| 415 | Format file tidak didukung |
| 422 | Validasi field gagal |
| 429 | Terlalu banyak percobaan (`Retry-After`) |
| 502 | Layanan pembayaran tidak terjangkau |

---

## 2. Auth

Semua path di bawah `/auth`.

### 2.1 POST `/auth/register`

Daftar akun baru sebagai `client`. **Belum** login — harus verifikasi OTP dulu.

**Request**

```json
{
  "name": "Bena",
  "email": "bena@contoh.com",
  "password": "Password123",
  "password_confirmation": "Password123"
}
```

| Field | Wajib | Aturan |
| --- | --- | --- |
| `name` | ✅ | maks 150 |
| `email` | ✅ | format email, unik |
| `password` | ✅ | 8–72 byte |
| `password_confirmation` | ❌ | harus sama dengan `password` jika dikirim |

**Response `201`**

```json
{
  "success": true,
  "message": "Registrasi berhasil. Silakan verifikasi email dengan kode OTP.",
  "data": { "id": "uuid", "name": "Bena", "email": "bena@contoh.com", "role": "client" }
}
```

**Error:** `400` input tidak valid · `409` email sudah terdaftar · `503` gagal kirim email

---

### 2.2 POST `/auth/verify-otp`

Verifikasi OTP yang dikirim ke email saat registrasi.

**Request**

```json
{ "email": "bena@contoh.com", "otp": "123456" }
```

**Response `200`**

```json
{
  "success": true,
  "message": "Email berhasil diverifikasi. Silakan login.",
  "data": { "id": "uuid", "name": "Bena", "email": "bena@contoh.com", "role": "client" }
}
```

**Error:** `400` OTP salah/kedaluwarsa · `409` sudah terverifikasi · `429` percobaan habis

OTP berlaku **10 menit**, maks **5 percobaan**.

---

### 2.3 POST `/auth/resend-otp`

Kirim ulang OTP registrasi.

**Request**

```json
{ "email": "bena@contoh.com" }
```

**Response `200`**

```json
{ "success": true, "message": "OTP baru berhasil dikirim." }
```

**Error:** `429` dengan `retry_after_seconds` (jeda minimal 60 detik)

---

### 2.4 POST `/auth/login`

Login email + password. **Langsung menerbitkan cookie session** (tanpa tahap OTP).

**Request**

```json
{ "email": "bena@contoh.com", "password": "Password123" }
```

**Response `200`** + `Set-Cookie: session_token=...`

```json
{
  "success": true,
  "message": "Login berhasil",
  "data": {
    "user": { "id": "uuid", "name": "Bena", "email": "bena@contoh.com", "role": "client" }
  }
}
```

`role` bernilai `client` atau `admin`. Pakai untuk guard navigasi (bukan pengamanan).

**Error:** `401` email/password salah · `403` akun nonaktif · `403` email belum diverifikasi

---

### 2.5 POST `/auth/logout`

Mencabut session di server + hapus cookie. Body kosong.

**Response `200`**

```json
{ "success": true, "message": "Logout berhasil" }
```

> Catatan: spec menyebut `204`, implementasi sekarang `200`.

---

### 2.6 GET `/auth/me`

Identitas pengguna aktif. Dipakai untuk cek sesi saat aplikasi dimuat.

**Response `200`**

```json
{
  "success": true,
  "message": "Data pengguna berhasil diambil",
  "data": { "user": { "id": "uuid", "name": "Bena", "email": "bena@contoh.com", "role": "client" } }
}
```

**Error:** `401` sesi tidak valid → arahkan ke halaman login.

---

## 3. Upload Gambar

### 3.1 POST `/admin/uploads` — Admin

**Request** `multipart/form-data`

| Field | Tipe | Wajib | Keterangan |
| --- | --- | --- | --- |
| `file` | File | ✅ | JPEG / PNG / WebP, maks **5 MB** |
| `purpose` | Text | ✅ | `banner` \| `story` \| `menu` |

```js
const form = new FormData();
form.append('file', fileInput.files[0]);
form.append('purpose', 'menu');
await fetch(`${BASE}/admin/uploads`, { method: 'POST', body: form, credentials: 'include' });
```

**Response `201`**

```json
{
  "success": true,
  "message": "Gambar berhasil diunggah.",
  "data": {
    "id": "uuid-upload",
    "url": "/uploads/menu/uuid.webp",
    "mime_type": "image/webp",
    "size_bytes": 34232,
    "width": 1600,
    "height": 700
  }
}
```

**Penting:** simpan `data.id` — itulah yang dipakai sebagai `image_id` di Banner / Cerita / Menu.

URL gambar relatif (`/uploads/...`). Gabungkan dengan origin backend, mis. `http://localhost:5000/uploads/...`.

**Error:** `400` file/purpose tidak ada · `413` > 5 MB · `415` bukan gambar valid (SVG/GIF ditolak)

---

### 3.2 DELETE `/admin/uploads/{id}` — Admin

Soft delete + hapus file fisik. **Response `204`** (tanpa body).

**Error:** `404` tidak ditemukan · `409` gambar masih dipakai banner/cerita/menu

---

## 4. Banner

### 4.1 GET `/banners` — Publik

Hanya banner `is_active = true`, urut `sort_order` naik.

Query: `page`, `per_page`, `q`

**Response `200`**

```json
{
  "success": true,
  "data": [
    {
      "id": "uuid",
      "title": "Makanan Rumahan Favorit",
      "subtitle": "Pesan dan ambil langsung di restoran",
      "image_id": "uuid-upload",
      "image": { "id": "uuid-upload", "url": "/uploads/banner/x.webp", "alt": "Hidangan" },
      "button_label": "Lihat Menu",
      "button_url": "/menu",
      "sort_order": 1,
      "is_active": true,
      "created_at": "2026-11-29T10:00:00.000Z",
      "updated_at": "2026-11-29T10:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "per_page": 20, "total": 1, "total_pages": 1 }
}
```

> `button_label` dan `button_url` selalu `null` bersamaan atau terisi bersamaan.

---

### 4.2 GET `/admin/banners` — Admin

Semua banner (termasuk nonaktif). Query: `page`, `per_page`, `is_active` (`true`/`false`), `q`.

Bentuk item sama seperti 4.1.

---

### 4.3 GET `/admin/banners/{id}` — Admin

Satu banner. Bentuk `data` sama seperti 4.1. Error `404` bila tidak ada.

---

### 4.4 POST `/admin/banners` — Admin

**Request**

```json
{
  "title": "Makanan Rumahan Favorit",
  "subtitle": "Pesan dan ambil langsung di restoran",
  "image_id": "uuid-upload",
  "image_alt": "Hidangan makanan rumahan",
  "button_label": "Lihat Menu",
  "button_url": "/menu",
  "sort_order": 1,
  "is_active": true
}
```

| Field | Wajib | Aturan |
| --- | --- | --- |
| `title` | ✅ | maks 150 |
| `image_id` | ✅ | ID hasil upload |
| `image_alt` | ✅ | maks 200 |
| `subtitle` | ❌ | maks 500 |
| `button_label` | ❌ | maks 100 |
| `button_url` | ❌ | path internal (`/menu`) atau `https://...` |
| `sort_order` | ❌ | integer ≥ 0, default 0 |
| `is_active` | ❌ | boolean, default `false` |

**Response `201`** — `{ success, message, data: <banner> }`

**Error `422`:** properti tak dikenal · panjang melebihi batas · `image_id` tidak ada · `button_label`/`button_url` hanya salah satu terisi · URL tidak aman (`javascript:`, `http://`, `//evil.com` ditolak)

---

### 4.5 PATCH `/admin/banners/{id}` — Admin

Kirim **hanya field yang berubah**. Bentuk field sama seperti 4.4.

**Response `200`** — `{ success, message, data: <banner> }`

**Error:** `404` tidak ada · `422` body kosong / validasi gagal

> Mengosongkan `button_url` saja akan ditolak. Kosongkan keduanya sekaligus.

---

### 4.6 DELETE `/admin/banners/{id}` — Admin

Soft delete. **Response `204`**. Error `404` bila sudah terhapus.

---

## 5. FAQ

### 5.1 GET `/faqs` — Publik

Hanya FAQ aktif, urut `sort_order`. Query: `page`, `per_page`.

**Response `200`**

```json
{
  "data": [
    {
      "id": "uuid",
      "question": "Bagaimana cara mengambil pesanan?",
      "answer": "Tunjukkan pesanan dan sampaikan kode pengambilan kepada admin.",
      "sort_order": 1,
      "is_active": true,
      "updated_at": "2026-11-29T10:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "per_page": 20, "total": 1, "total_pages": 1 }
}
```

### 5.2 GET `/admin/faqs` — Admin

Semua FAQ. Query: `page`, `per_page`, `is_active`, `q`.

### 5.3 POST `/admin/faqs` — Admin

```json
{
  "question": "Bagaimana cara mengambil pesanan?",
  "answer": "Tunjukkan pesanan dan sampaikan kode pengambilan kepada admin.",
  "sort_order": 1,
  "is_active": true
}
```

| Field | Wajib | Aturan |
| --- | --- | --- |
| `question` | ✅ | maks 300 |
| `answer` | ✅ | maks 5000 |
| `sort_order` | ❌ | integer ≥ 0, default 0 |
| `is_active` | ❌ | boolean, default `false` |

**Response `201`** — `{ data: <faq>, message: "FAQ berhasil disimpan" }`

### 5.4 PATCH `/admin/faqs/{id}` — Admin

Kirim sebagian field. **Response `200`**. Error `404` / `422`.

### 5.5 DELETE `/admin/faqs/{id}` — Admin

Soft delete. **Response `204`**.

---

## 6. Cerita (Single Resource)

Hanya ada **satu** cerita. `PUT` membuat atau mengganti seluruhnya.

### 6.1 GET `/stories/current` — Publik

**Response `200`** — `{ "data": null }` bila belum ada / nonaktif, atau:

```json
{
  "data": {
    "id": "uuid",
    "title": "Kisah Makanan Kami",
    "image_id": "uuid-upload",
    "image": { "id": "uuid-upload", "url": "/uploads/story/x.webp", "alt": "Dapur" },
    "paragraphs": ["Perjalanan kami berawal dari resep keluarga."],
    "is_active": true,
    "updated_at": "2026-11-29T10:00:00.000Z"
  }
}
```

### 6.2 GET `/admin/story` — Admin

Sama seperti 6.1, **termasuk draft** (`is_active: false`). `data: null` jika belum ada.

### 6.3 PUT `/admin/story` — Admin

**Ganti seluruh isi.** Kirim payload lengkap setiap kali.

```json
{
  "title": "Kisah Makanan Kami",
  "image_id": "uuid-upload",
  "image_alt": "Dapur tempat resep keluarga dibuat",
  "paragraphs": ["Perjalanan kami berawal dari resep keluarga.", "Paragraf kedua."],
  "is_active": true
}
```

| Field | Wajib | Aturan |
| --- | --- | --- |
| `title` | ✅ | maks 200 |
| `paragraphs` | ✅ | array 1–30 string, tiap item tidak kosong, maks 5000 |
| `is_active` | ✅ | boolean |
| `image_id` | ❌ | UUID upload, atau `null` untuk **hapus gambar** |
| `image_alt` | ❌ | wajib diisi bila ada gambar; harus `null` bila `image_id: null` |

**Response `201`** saat pertama dibuat, **`200`** saat memperbarui. Bentuk `data` sama seperti 6.1.

> Paragraf lama otomatis diganti, tidak menumpuk.

---

## 7. Menu

### 7.1 GET `/menus` — Publik

Hanya menu aktif, urut `sort_order`. Query: `category` (`makanan`/`minuman`), `is_available` (`true`/`false`), `q`, `page`, `per_page`.

**Response `200`**

```json
{
  "data": [
    {
      "id": "uuid",
      "name": "Nasi Goreng",
      "description": "Nasi goreng dengan telur dan acar",
      "category": "makanan",
      "price": 25000,
      "image_id": "uuid-upload",
      "image": { "id": "uuid-upload", "url": "/uploads/menu/x.webp", "alt": "Sepiring nasi goreng" },
      "is_available": true,
      "is_active": true,
      "sort_order": 1,
      "updated_at": "2026-11-29T10:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "per_page": 20, "total": 1, "total_pages": 1 }
}
```

> Menu aktif tapi `is_available: false` **tetap muncul** di publik (tampilkan label "Habis"), tapi tidak bisa dipesan.

### 7.2 GET `/admin/menus` — Admin

Semua menu. Query: `category`, `is_available`, `is_active`, `q`, `page`, `per_page`.

### 7.3 POST `/admin/menus` — Admin

```json
{
  "name": "Nasi Goreng",
  "description": "Nasi goreng dengan telur dan acar",
  "category": "makanan",
  "price": 25000,
  "image_id": "uuid-upload",
  "image_alt": "Sepiring nasi goreng",
  "is_available": true,
  "is_active": true,
  "sort_order": 1
}
```

| Field | Wajib | Aturan |
| --- | --- | --- |
| `name` | ✅ | maks 150 |
| `category` | ✅ | `makanan` / `minuman` |
| `price` | ✅ | **integer > 0** (rupiah, tanpa desimal) |
| `image_id` | ✅ | ID upload |
| `image_alt` | ✅ | maks 200 |
| `description` | ❌ | maks 2000 |
| `is_available` | ❌ | default `true` |
| `is_active` | ❌ | default `false` |
| `sort_order` | ❌ | default 0 |

**Response `201`** — `{ data: <menu>, message: "Menu berhasil disimpan" }`

**Error `422`:** `price` 0 / desimal / string · kategori salah · properti tak dikenal

### 7.4 PATCH `/admin/menus/{id}` — Admin

Kirim field yang berubah. **Response `200`**. Error `404` / `422`.

### 7.5 DELETE `/admin/menus/{id}` — Admin

Soft delete. **Response `204`**. Snapshot pada order lama tetap utuh.

---

## 8. Rating / Ulasan

### 8.1 GET `/ratings` — Publik

Hanya ulasan `published`. Query: `score` (1–5), `page`, `per_page`.

**Response `200`** — **tanpa data pribadi**:

```json
{
  "data": [
    {
      "id": "uuid",
      "display_name": "Bena",
      "score": 5,
      "comment": "Makanannya enak.",
      "created_at": "2026-11-29T10:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "per_page": 20, "total": 1, "total_pages": 1 }
}
```

### 8.2 POST `/orders/{id}/rating` — Customer (pemilik)

**Request**

```json
{ "score": 5, "comment": "Makanannya enak dan pengambilan cepat." }
```

| Field | Wajib | Aturan |
| --- | --- | --- |
| `score` | ✅ | integer 1–5 |
| `comment` | ❌ | maks 2000, boleh `null` |

**Response `201`**

```json
{
  "data": {
    "id": "uuid",
    "order_id": "uuid-order",
    "score": 5,
    "comment": "Makanannya enak.",
    "status": "pending",
    "created_at": "2026-11-29T10:00:00.000Z"
  },
  "message": "Ulasan berhasil dikirim dan menunggu moderasi"
}
```

Status awal selalu `pending` — belum tampil di publik.

**Error:** `404` order bukan milikmu · `409 ORDER_NOT_COMPLETED` · `409 RATING_ALREADY_EXISTS` · `422`

### 8.3 GET `/admin/ratings` — Admin

Semua ulasan. Query: `status` (`pending`/`published`/`hidden`), `score`, `order_id`, `page`, `per_page`.

```json
{
  "data": [
    {
      "id": "uuid",
      "order_id": "uuid-order",
      "order_number": "ORD-20261129-0001",
      "client": { "id": "uuid-user", "name": "Bena", "email": "bena@contoh.com" },
      "score": 5,
      "comment": "...",
      "status": "pending",
      "moderation_reason": null,
      "moderated_by": null,
      "moderated_at": null,
      "created_at": "...",
      "updated_at": "..."
    }
  ],
  "meta": { "page": 1, "per_page": 20, "total": 1, "total_pages": 1 }
}
```

### 8.4 PATCH `/admin/ratings/{id}` — Admin

```json
{ "status": "published", "moderation_reason": null }
```

| Field | Wajib | Aturan |
| --- | --- | --- |
| `status` | ❌* | `pending` / `published` / `hidden` |
| `moderation_reason` | ❌* | **wajib** bila `status = hidden` |

\* minimal salah satu dikirim.

**Response `200`** — `{ data: <rating>, message }`

**Error:** `422` menyembunyikan tanpa alasan · admin mencoba kirim `score`/`comment` (ditolak) · `404`

---

## 9. Order (Customer)

Semua endpoint ini memerlukan login dengan role **`client`**. Admin mendapat `403`.

### 9.1 POST `/orders/quote`

Hitung total tanpa membuat order.

**Request**

```json
{
  "items": [
    { "menu_id": "uuid-menu", "quantity": 2, "notes": "Tidak pedas" },
    { "menu_id": "uuid-menu-2", "quantity": 1 }
  ]
}
```

| Field | Wajib | Aturan |
| --- | --- | --- |
| `items` | ✅ | 1–50 item |
| `items[].menu_id` | ✅ | UUID menu |
| `items[].quantity` | ✅ | integer 1–99 |
| `items[].notes` | ❌ | maks 300 |

`menu_id` tidak boleh duplikat.

**Response `200`**

```json
{
  "data": {
    "items": [
      { "menu_id": "uuid", "menu_name": "Nasi Goreng", "unit_price": 25000, "quantity": 2, "line_total": 50000, "notes": "Tidak pedas" }
    ],
    "subtotal": 50000,
    "tax_amount": 0,
    "service_fee": 0,
    "total": 50000,
    "currency": "IDR"
  }
}
```

**Error:** `409 MENU_UNAVAILABLE` (nonaktif/habis) · `404 MENU_NOT_FOUND` · `422 DUPLICATE_MENU` / items tidak valid

> Harga selalu dari server. `price` yang kamu kirim diabaikan.

### 9.2 POST `/orders`

**Request**

```json
{
  "items": [{ "menu_id": "uuid-menu", "quantity": 2, "notes": "Tidak pedas" }],
  "customer_name": "Bena",
  "customer_phone": "081234567890",
  "notes": "Ambil sore"
}
```

| Field | Wajib | Aturan |
| --- | --- | --- |
| `items` | ✅ | sama seperti quote |
| `customer_name` | ✅ | maks 150 |
| `customer_phone` | ✅ | 8–15 digit, awalan `+` opsional |
| `notes` | ❌ | maks 1000 |

**Header opsional tapi disarankan:**

```
Idempotency-Key: order-<uuid-acak>
```

Mencegah order ganda saat user klik dua kali / network retry.

**Response `201`**

```json
{
  "data": {
    "id": "uuid-order",
    "order_number": "ORD-20261129-0001",
    "order_status": "awaiting_payment",
    "payment_status": "unpaid",
    "currency": "IDR",
    "items": [
      { "menu_id": "uuid", "menu_name": "Nasi Goreng", "unit_price": 25000, "quantity": 2, "line_total": 50000, "notes": "Tidak pedas" }
    ],
    "subtotal": 50000,
    "tax_amount": 0,
    "service_fee": 0,
    "total": 50000,
    "customer_name": "Bena",
    "customer_phone": "081234567890",
    "notes": "Ambil sore",
    "payment_expires_at": "2026-11-29T11:30:00.000Z",
    "created_at": "2026-11-29T11:00:00.000Z"
  }
}
```

Batas bayar **30 menit** sejak dibuat.

**Error:** `409 IDEMPOTENCY_CONFLICT` (key sama, body beda) · `409 MENU_UNAVAILABLE` · `422`

### 9.3 GET `/orders`

Riwayat milik sendiri. Query: `order_status`, `payment_status`, `page`, `per_page`.

Bentuk item sama seperti 9.2.

### 9.4 GET `/orders/{id}`

Detail + blok `payment`.

```json
{
  "data": {
    "id": "uuid-order",
    "order_number": "ORD-20261129-0001",
    "order_status": "awaiting_payment",
    "payment_status": "pending",
    "items": [ ... ],
    "subtotal": 50000,
    "tax_amount": 0,
    "service_fee": 0,
    "total": 50000,
    "payment_expires_at": "...",
    "created_at": "...",
    "payment": {
      "id": "uuid-attempt",
      "status": "pending",
      "qr_url": "https://api.sandbox.midtrans.com/v2/qris/<id>/qr-code",
      "expires_at": "2026-11-29T11:15:00.000Z",
      "initialization_pending": false
    }
  }
}
```

`payment` bernilai `null` bila belum ada pembayaran. `qr_url` hanya terisi selama QR masih bisa dibayar.

**Error:** `404` (termasuk order milik orang lain — memang disengaja)

### 9.5 POST `/orders/{id}/payment`

Membuat QRIS dinamis. Body kosong `{}`.

**Response `201`** (baru) atau **`200`** (QR lama masih berlaku):

```json
{
  "data": {
    "order_id": "uuid-order",
    "payment_id": "uuid-attempt",
    "provider": "midtrans",
    "payment_type": "qris",
    "payment_status": "pending",
    "qr_string": "00020101021226620014COM.GO-JEK...",
    "qr_url": "https://api.sandbox.midtrans.com/v2/qris/<id>/qr-code",
    "expires_at": "2026-11-29T11:15:00.000Z"
  }
}
```

**Cara menampilkan QR:** pakai `qr_url` langsung sebagai `<img src>`, atau render `qr_string` dengan library QR.

**Error:** `409 ORDER_ALREADY_PAID` · `409 ORDER_NOT_PAYABLE` · `202 PAYMENT_INITIALIZING` (provider timeout, polling lewat sync)

### 9.6 POST `/orders/{id}/payment/sync`

Minta server memeriksa status ke Midtrans. Body kosong.

**Response `200`**

```json
{ "data": { "order_id": "uuid", "payment_status": "paid", "order_status": "paid" } }
```

Pakai untuk polling setelah user bayar. **Error `502`** bila provider tak terjangkau.

### 9.7 POST `/orders/{id}/cancel`

Membatalkan order yang belum lunas. Body kosong.

**Response `200`**

```json
{ "data": { "id": "uuid", "order_status": "cancelled" }, "message": "Pesanan berhasil dibatalkan" }
```

**Error:** `409 ORDER_ALREADY_PAID`

### 9.8 GET `/orders/{id}/pickup-code`

Kode 4 digit untuk serah terima. Hanya pemilik, hanya setelah `paid`.

**Response `200`** + header `Cache-Control: no-store`

```json
{
  "data": {
    "order_id": "uuid",
    "order_number": "ORD-20261129-0001",
    "pickup_code": "7048",
    "order_status": "paid"
  }
}
```

**Error:** `409 PAYMENT_NOT_PAID` · `409 PICKUP_CODE_ALREADY_USED` · `409 PICKUP_BLOCKED`

---

## 10. Admin Order

Semua endpoint memerlukan login `admin`.

### 10.1 GET `/admin/orders`

Query: `order_status`, `payment_status`, `requires_review` (`true`/`false`), `date_from` & `date_to` (`YYYY-MM-DD`, Asia/Jakarta), `q` (nomor order / nama), `page`, `per_page`.

**Response `200`**

```json
{
  "data": [
    {
      "id": "uuid",
      "order_number": "ORD-20261129-0001",
      "order_status": "paid",
      "payment_status": "paid",
      "requires_review": false,
      "review_reason": null,
      "customer": { "id": "uuid", "name": "Bena", "email": null },
      "customer_phone": "081234567890",
      "notes": null,
      "items": [ ... ],
      "subtotal": 50000,
      "tax_amount": 0,
      "service_fee": 0,
      "total": 50000,
      "currency": "IDR",
      "payment_expires_at": "...",
      "paid_at": "...",
      "preparing_at": null,
      "ready_at": null,
      "completed_at": null,
      "created_at": "..."
    }
  ],
  "meta": { "page": 1, "per_page": 20, "total": 1, "total_pages": 1 }
}
```

### 10.2 GET `/admin/orders/{id}`

Sama seperti 10.1 untuk satu order, ditambah:

| Field | Isi |
| --- | --- |
| `payment` | `{ id, provider_order_id, provider_transaction_id, status, provider_status, fraud_status, amount, expires_at, paid_at }` atau `null` |
| `payment_attempts` | `[{ id, status, provider_status, is_active, created_at }]` |
| `status_history` | `[{ statusType, fromValue, toValue, source, reason, createdAt }]` |

> **`pickup_code` TIDAK ada** di respons admin. Admin memverifikasi kode, bukan membacanya.

### 10.3 PATCH `/admin/orders/{id}/status`

```json
{ "order_status": "preparing" }
```

Hanya `preparing` atau `ready`. Alur sah: `paid → preparing → ready`.

**Response `200`**

```json
{
  "data": { "id": "uuid", "order_status": "preparing", "payment_status": "paid" },
  "message": "Status pesanan diubah menjadi preparing"
}
```

**Error:** `422` status selain preparing/ready · `409 INVALID_ORDER_TRANSITION` · `409 PAYMENT_NOT_PAID` · `409 PICKUP_BLOCKED`

### 10.4 POST `/admin/orders/{id}/complete`

Verifikasi kode saat serah terima.

```json
{ "pickup_code": "7048" }
```

**Response `200`**

```json
{
  "data": { "id": "uuid", "order_status": "completed", "payment_status": "paid", "completed_at": "..." },
  "message": "Kode valid. Serah terima pesanan berhasil dikonfirmasi."
}
```

| Kondisi | Respons |
| --- | --- |
| Bukan 4 digit | `422 VALIDATION_ERROR` |
| Kode salah | `422 INVALID_PICKUP_CODE` + `attempts_left` |
| Belum ready | `409 ORDER_NOT_READY` |
| Belum paid | `409 PAYMENT_NOT_PAID` |
| Sudah completed | `200` hasil sebelumnya (aman, idempoten) |
| Review/refund/dispute | `409 PICKUP_BLOCKED` |
| 5× salah | `429 PICKUP_CODE_LOCKED` + `Retry-After` |

### 10.5 POST `/admin/orders/{id}/payment/sync`

Sinkronisasi paksa ke Midtrans. Body kosong.

**Response `200`**

```json
{
  "data": {
    "order_id": "uuid",
    "payment_status": "paid",
    "provider_status": "settlement",
    "fraud_status": "accept"
  }
}
```

---

## 11. Webhook (JANGAN dipanggil frontend)

`POST /payments/midtrans/notifications` — hanya untuk Midtrans. Membutuhkan `signature_key` valid.

---

## 12. Status Reference

**`order_status`**

| Status | Arti |
| --- | --- |
| `awaiting_payment` | Menunggu pembayaran |
| `paid` | Lunas, kode tersedia |
| `preparing` | Sedang disiapkan |
| `ready` | Siap diambil |
| `completed` | Sudah diserahkan |
| `cancelled` | Dibatalkan |
| `expired` | Kedaluwarsa |

**`payment_status`:** `unpaid`, `pending`, `paid`, `failed`, `expired`, `cancelled`, `partially_refunded`, `refunded`, `disputed`

**`rating.status`:** `pending`, `published`, `hidden`

---

## 13. Alur Integrasi yang Disarankan

### 13.1 Customer — pesan sampai ambil

```
1. GET  /menus                        → tampilkan menu
2. POST /orders/quote                 → tampilkan rincian harga
3. POST /orders                       → dapat order_id (kirim Idempotency-Key)
4. POST /orders/{id}/payment          → dapat qr_url → tampilkan QR
5. (user scan & bayar)
6. POST /orders/{id}/payment/sync     → polling tiap ~5 detik sampai paid
7. GET  /orders/{id}/pickup-code      → tampilkan kode 4 digit
```

Hentikan polling saat `payment_status` jadi `paid` / `expired` / `failed`, atau saat halaman ditutup.

### 13.2 Admin — proses pesanan

```
GET   /admin/orders?order_status=paid     → daftar masuk
PATCH /admin/orders/{id}/status           → { order_status: "preparing" }
PATCH /admin/orders/{id}/status           → { order_status: "ready" }
POST  /admin/orders/{id}/complete         → { pickup_code: "7048" }
```

### 13.3 Admin — kelola konten

```
POST   /admin/uploads      → dapat image_id
POST   /admin/menus        → pakai image_id
PATCH  /admin/menus/{id}
DELETE /admin/menus/{id}
```

Alur sama untuk banner, FAQ, dan cerita.

---

## 14. Helper yang Disarankan di Frontend

```js
const BASE = 'http://localhost:5000/api/v1';

async function api(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    credentials: 'include', // WAJIB agar cookie terkirim
    headers: raw ? headers : { 'Content-Type': 'application/json', ...headers },
    body: raw ? body : body ? JSON.stringify(body) : undefined,
  });

  if (res.status === 204) return { ok: true, data: null };

  const json = await res.json().catch(() => ({}));

  // Dukung dua bentuk envelope sekaligus
  const error = json.error ?? (json.success === false ? { message: json.message } : null);

  if (!res.ok || error) {
    const err = new Error(error?.message ?? 'Permintaan gagal');
    err.status = res.status;
    err.code = error?.code;
    err.fields = error?.fields;
    throw err;
  }

  return { ok: true, data: json.data, meta: json.meta, message: json.message };
}
```

Contoh pemakaian:

```js
await api('/auth/login', { method: 'POST', body: { email, password } });
const { data } = await api('/menus?category=makanan');
await api('/orders', {
  method: 'POST',
  headers: { 'Idempotency-Key': crypto.randomUUID() },
  body: { items, customer_name, customer_phone },
});
```

Upload (jangan set `Content-Type`, biarkan browser mengisi boundary):

```js
const form = new FormData();
form.append('file', file);
form.append('purpose', 'menu');
await api('/admin/uploads', { method: 'POST', body: form, raw: true, headers: {} });
```

---

## 15. Menjalankan Backend (untuk Frontend / Teman Tim)

### 15.1 Tanpa Docker

```bash
bun install
bun run dev          # http://localhost:5000
```

Butuh PostgreSQL yang berjalan dan `DATABASE_URL` di `.env`.

### 15.2 Dengan Docker

```bash
# 1. Isi minimal variabel ini di .env
JWT_SECRET=ganti-dengan-string-acak-panjang

# 2. Nyalakan API + PostgreSQL
docker compose up --build

# 3. Cek
curl http://localhost:5000/health
```

Yang terjadi otomatis:
1. Container `db` (PostgreSQL 16) dibuat beserta volume persisten.
2. Container `api` menunggu DB siap, lalu **menjalankan migrasi SQL**, kemudian start server.

Data yang persisten (tidak hilang saat container dihapus):
- `db_data` → seluruh data PostgreSQL
- `uploads_data` → file gambar hasil upload

Perintah penting:

```bash
docker compose logs -f api     # lihat log API
docker compose down            # matikan (data tetap)
docker compose down -v         # matikan + hapus semua data (reset total)
docker compose up --build -d   # rebuild di background
```

Untuk frontend yang berjalan di luar Docker, set `FRONTEND_URL` di `.env`:

```
FRONTEND_URL=http://localhost:3000
```

Supaya CORS mengizinkan origin frontend tersebut.

---

## 16. Ringkasan Endpoint

| # | Method | Endpoint | Akses |
| --- | --- | --- | --- |
| 1 | POST | `/auth/register` | Publik |
| 2 | POST | `/auth/verify-otp` | Publik |
| 3 | POST | `/auth/resend-otp` | Publik |
| 4 | POST | `/auth/login` | Publik |
| 5 | POST | `/auth/logout` | Login |
| 6 | GET | `/auth/me` | Login |
| 7 | POST | `/admin/uploads` | Admin |
| 8 | DELETE | `/admin/uploads/{id}` | Admin |
| 9 | GET | `/banners` | Publik |
| 10 | GET | `/admin/banners` | Admin |
| 11 | GET | `/admin/banners/{id}` | Admin |
| 12 | POST | `/admin/banners` | Admin |
| 13 | PATCH | `/admin/banners/{id}` | Admin |
| 14 | DELETE | `/admin/banners/{id}` | Admin |
| 15 | GET | `/faqs` | Publik |
| 16 | GET | `/admin/faqs` | Admin |
| 17 | POST | `/admin/faqs` | Admin |
| 18 | PATCH | `/admin/faqs/{id}` | Admin |
| 19 | DELETE | `/admin/faqs/{id}` | Admin |
| 20 | GET | `/stories/current` | Publik |
| 21 | GET | `/admin/story` | Admin |
| 22 | PUT | `/admin/story` | Admin |
| 23 | GET | `/menus` | Publik |
| 24 | GET | `/admin/menus` | Admin |
| 25 | POST | `/admin/menus` | Admin |
| 26 | PATCH | `/admin/menus/{id}` | Admin |
| 27 | DELETE | `/admin/menus/{id}` | Admin |
| 28 | GET | `/ratings` | Publik |
| 29 | POST | `/orders/{id}/rating` | Customer |
| 30 | GET | `/admin/ratings` | Admin |
| 31 | PATCH | `/admin/ratings/{id}` | Admin |
| 32 | POST | `/orders/quote` | Customer |
| 33 | POST | `/orders` | Customer |
| 34 | GET | `/orders` | Customer |
| 35 | GET | `/orders/{id}` | Customer |
| 36 | POST | `/orders/{id}/payment` | Customer |
| 37 | POST | `/orders/{id}/payment/sync` | Customer |
| 38 | POST | `/orders/{id}/cancel` | Customer |
| 39 | GET | `/orders/{id}/pickup-code` | Customer |
| 40 | POST | `/payments/midtrans/notifications` | Midtrans |
| 41 | GET | `/admin/orders` | Admin |
| 42 | GET | `/admin/orders/{id}` | Admin |
| 43 | PATCH | `/admin/orders/{id}/status` | Admin |
| 44 | POST | `/admin/orders/{id}/complete` | Admin |
| 45 | POST | `/admin/orders/{id}/payment/sync` | Admin |

---

## 17. Catatan Penting untuk Frontend

1. **Cookie, bukan token.** Tidak ada `Authorization: Bearer`. Wajib `credentials: 'include'` / `withCredentials: true`.
2. **Role hanya untuk navigasi.** Backend tetap memeriksa role; menyembunyikan tombol di frontend tidak cukup.
3. **Jangan kirim harga/total/user_id.** Backend mengabaikannya dan memakai data dari database.
4. **`Idempotency-Key` cegah order ganda.** Gunakan UUID acak per percobaan order.
5. **QRIS hanya bisa discan di sandbox** lewat https://simulator.sandbox.midtrans.com/qris — aplikasi e-wallet asli tidak akan mengenalinya.
6. **Bug yang sudah dicegah:** webhook dengan signature valid tapi QR belum dibayar **tidak** akan melunasi order. Jangan andalkan callback browser; pakai `sync`.
