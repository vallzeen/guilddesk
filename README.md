GuildDesk is a Windows desktop application for running multiple AI agents in a single workspace. It is built with Tauri, React, and a local Node.js engine, and includes provider/model configuration and token usage tracking.

# GuildDesk

Aplikasi desktop Windows berbasis Tauri v2, React, dan engine Node.js lokal pada `127.0.0.1:47821`.

## Pengembangan

Gunakan Node.js >=22.13, dependensi root dan `engine/` yang sudah terpasang, serta toolchain Rust/MSVC untuk Tauri. Jalankan engine dengan `npm --prefix engine start` dan UI dengan `npm run tauri dev` di terminal terpisah. Debug build tidak menyalakan atau mematikan engine.

DB development tetap berada di `data.local/guilddesk.sqlite`, relatif terhadap working directory engine seperti sebelumnya (biasanya `engine/data.local/` jika memakai `npm --prefix engine start`).

## Build installer Windows

Jalankan dari root proyek:

```bat
build-app.bat
```

Alternatif: `npm run build:app` atau `npm run tauri -- build`. Hook Tauri menjalankan typecheck dan kompilasi engine, menyiapkan resource production, lalu menjalankan `npm run build` sebelum kompilasi Rust dan installer. Tidak perlu memasang Node.js di komputer pengguna.

Prasyarat mesin build: Windows, Node.js >=22.13 dengan `node:sqlite`, Rust target MSVC, Visual Studio C++ Build Tools dan Windows SDK. Tauri menggunakan WiX untuk MSI dan NSIS untuk installer EXE; build pertama dapat mengunduh tool bundler. Arsitektur Node.js harus sesuai target Tauri. WebView2 diperlukan saat menjalankan aplikasi; installer Tauri dapat memasangnya bila belum tersedia.

Hasil build standar:

- `src-tauri/target/release/bundle/nsis/GuildDesk_0.1.0_x64-setup.exe`
- `src-tauri/target/release/bundle/msi/GuildDesk_0.1.0_x64_en-US.msi`

Nama/arsitektur mengikuti versi dan target build. Gunakan installer untuk distribusi. Executable aplikasi di `target/release/` membutuhkan direktori resource `engine/` di sebelahnya; menyalin executable itu sendirian tidak cukup.

Engine didistribusikan sebagai JavaScript ESM hasil `tsc`, dependensi production dari instalasi `engine/node_modules`, dan salinan `node.exe` mesin build dalam resource Tauri. SQLite menggunakan `node:sqlite` bawaan runtime sehingga tidak membutuhkan addon SQLite dengan ABI terpisah. Dependensi tidak dipadatkan menjadi executable sidecar untuk mempertahankan resolusi package dan asset runtime aslinya. Script tidak menyalin DB, `.env`, source workspace, atau dev dependencies. Node yang dipakai tercatat dalam `engine/runtime.json` pada resource hasil build.

Lisensi Node sesuai versi runtime diunduh dari repository resmi Node.js. Untuk build offline, arahkan `GUILDDESK_NODE_LICENSE` ke salinan file `LICENSE` Node.js yang sesuai sebelum build. Dependensi dan tool bundler juga harus sudah tersedia untuk build offline.

## Data dan konfigurasi desktop

Release build menyimpan DB di `%APPDATA%\GuildDesk\guilddesk.sqlite`, konfigurasi opsional di `%APPDATA%\GuildDesk\.env`, dan log startup di `%APPDATA%\GuildDesk\engine.log`. Aplikasi tidak menulis DB ke direktori instalasi. Pengaturan model/provider yang sudah ada tetap disimpan dalam DB.

Override yang tersedia:

- `GUILDDESK_DATA_DIR`: direktori data absolut; set sebelum membuka aplikasi. Folder ini juga menjadi working directory engine production.
- `GUILDDESK_DB_PATH`: file DB tertentu. Path absolut disarankan; path relatif dihitung dari direktori data untuk production, dan working directory untuk dev. Bisa diatur lewat environment atau `.env` di direktori data. Environment yang sudah ada lebih diprioritaskan daripada `.env`.

Saat pertama dibuka, aplikasi membuat DB baru hanya bila file tujuan belum ada. DB development tidak disalin, dihapus, atau ditimpa otomatis. Untuk memakai DB lama, tutup engine lama terlebih dahulu, lalu isi `.env` pada direktori data dengan path absolut, misalnya:

```dotenv
GUILDDESK_DB_PATH=D:\Data\GuildDesk\guilddesk.sqlite
```

Pilih file DB lama yang sebenarnya. Ini memakai DB tersebut langsung, termasuk migrasi skema normal engine. Untuk memindahkan data, tutup semua instance engine, buat backup, lalu salin DB ke direktori data hanya jika file tujuan belum ada. Jangan menyalin SQLite yang sedang aktif tanpa backup SQLite yang konsisten; file WAL dapat memuat transaksi yang belum masuk ke file DB utama. Jangan menimpa DB tujuan yang sudah berisi data.

Release memeriksa health backend sebelum menjalankan engine bawaan. Engine yang sudah aktif (termasuk engine dev) digunakan kembali dan tidak dihentikan saat aplikasi ditutup. Bila port dipakai layanan yang tidak lolos health check, aplikasi menampilkan kesalahan. Engine yang dibuat aplikasi berjalan tanpa jendela CMD, menerima perintah shutdown melalui stdin, lalu ditunggu hingga tiga detik. Windows Job Object memastikan turunan proses yang masih hidup juga dihentikan, termasuk bila aplikasi desktop berhenti mendadak. Tutup aplikasi pemilik engine terakhir setelah pekerjaan selesai bila beberapa instance UI berbagi backend yang sama.

UI memberi waktu startup sepuluh detik, mengulang WebSocket otomatis, dan mengulang pembacaan REST saat koneksi belum tersedia. Request yang mengubah data tidak dikirim ulang otomatis.

## Verifikasi

```bat
npx tsc --noEmit -p engine/tsconfig.json
npm --prefix engine test
npm run build
npm run desktop:prepare
npm run test:desktop
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
npm run tauri -- build
npm run test:desktop:release
```

`test:desktop` menguji runtime bawaan tanpa Node dari `PATH`, pemuatan `.env`, persistensi DB setelah restart, dan shutdown melalui stdin menggunakan data sementara. Tes melewati pemeriksaan bila port 47821 sedang dipakai agar engine yang ada tidak disentuh. Tes Rust memeriksa penghentian proses turunan, termasuk ketika proses induk sudah keluar bersih.

`test:desktop:release` membuka dan menutup jendela executable release dengan data sementara, memeriksa auto-start/stop dan persistensi, lalu memastikan engine yang sudah aktif tetap hidup setelah jendela desktop ditutup. Tes mengaktifkan debugging WebView2 lokal hanya pada proses pengujian, memeriksa status koneksi UI dan exception JavaScript, serta mencatat lokasi screenshot di folder sementara OpenCode. Jalankan pada sesi Windows interaktif setelah build selesai; tes ini juga melewati pemeriksaan bila port engine sedang dipakai.

Smoke test desktop: dengan port 47821 kosong, buka aplikasi hasil instalasi; periksa DB/log di direktori data, gunakan UI, tutup jendela, lalu pastikan port dan proses engine milik aplikasi sudah berhenti. Ulangi dengan engine dev aktif untuk memastikan desktop menggunakannya kembali dan tidak mematikannya. Uji pada akun Windows biasa dan lokasi instalasi yang tidak dapat ditulisi, serta pastikan data tetap ada setelah aplikasi dibuka ulang atau installer diperbarui.
