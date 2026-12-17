# GuildDesk Orchestrator

Modul ini menyediakan runtime orchestration yang dapat dipanggil dari server GuildDesk.
Belum ada wiring WebSocket/server, database produksi, atau sandbox terminal di modul ini.
Semua tipe UI/event memakai `shared/protocol.ts` tanpa mengubah protokol tersebut.

## Arsitektur

- `turnManager.ts`: FIFO eksklusif per grup. Grup berbeda boleh berjalan paralel.
  Setiap giliran mempunyai `AbortController`. Stop membatalkan antrean lama dan signal
  giliran aktif. Lock baru dilepas ketika promise pekerjaan aktif benar-benar selesai.
- `guildEngine.ts`: menerima `ClientWsEvent`, mempersist pesan dan proposal, menjalankan
  agent/tool loop, lalu mengirim `EngineWsEvent`. Transport menerima snapshot event.
- `openAiStream.ts`: klien OpenAI compatible berbasis `fetch` bawaan Node, tanpa SDK.
- `ports.ts`: kontrak repository, LLM, tool, schema functions, dan callback output.
- `toolPolicy.ts`: izin dispatcher, validasi argumen, schema functions, dan scope path.
- `testFixtures.ts`: repository terklon, terminal/file stub, serta model skrip **khusus tes**.
  Jangan dipakai sebagai adapter produksi.

Gunakan satu instance `GuildEngine`/`TurnManager` untuk seluruh event dalam satu proses.
Lock ini tidak terdistribusi. Dua proses atau dua instance aktif yang menggunakan grup
sama memerlukan ownership/lock pada lapisan host.

## API dan bootstrap adapter

Contoh lengkap factory yang dapat dipasang setelah adapter database/tools tersedia:

```ts
import { GuildEngine } from './engine/orchestrator/guildEngine.ts';
import type {
  RepositoryPort, ToolContext, ToolRequest, ToolResult,
} from './engine/orchestrator/ports.ts';
import type { ClientWsEvent, EngineWsEvent } from './shared/protocol.ts';

export function bootstrapGuildDesk(
  repository: RepositoryPort,
  executeTool: (request: ToolRequest, context: ToolContext) => Promise<ToolResult>,
  publish: (event: EngineWsEvent) => void,
) {
  const engine = new GuildEngine({
    repository,
    tools: { execute: (request, context) => executeTool(request, context) },
    emit: publish,
    // model tidak diisi: memakai OpenAiStreamer dengan fetch bawaan.
    maxToolRounds: 8,
  });
  return {
    engine,
    handleClientEvent: (event: ClientWsEvent): Promise<void> => engine.handle(event),
  };
}
```

Host memvalidasi JSON WebSocket menjadi union `ClientWsEvent`, melakukan autentikasi dan
otorisasi akses grup, kemudian memanggil `handleClientEvent`. `publish` harus sinkron,
tidak melempar exception, dan mengirim event kepada subscriber grup yang berhak.
Tangani rejection promise pada batas transport. Jangan log config provider/API key.

`new GuildEngine({ repository, tools, emit, model?, turns?, maxToolRounds? })` menerima
LLM dan turn manager injeksi untuk pengujian/integrasi. `engine.handle(event)` menghasilkan
`Promise<void>`. Invalid/stale approval, konfigurasi hilang, batas loop, dan stop menolak
promise serta menulis pesan sistem untuk kegagalan di dalam giliran. Penolakan terminal
langsung tidak menambahkan pesan jika exec ID tidak cocok. Pipeline build/test yang
selesai tetapi tetap gagal menghasilkan laporan akhir `FAILED`; promise pipeline selesai
normal karena hasil pengujian sudah dipersist, bukan ditandai sebagai error transport.

`engine.turns.run(groupId, async ({ id, groupId, signal }) => result)` juga tersedia untuk
pekerjaan grup oleh host. Semua pekerjaan yang mengubah workspace harus memakai lock
yang sama. `stop(groupId)` sinkron; `isBusy(groupId)` tetap true untuk tool resistan abort
sampai tool itu settle. Jangan memanggil `run` secara rekursif untuk grup yang sama.

Repository wajib menyediakan:

| Metode | Kontrak |
| --- | --- |
| `getGroup(id)` / `saveGroup(group)` | Snapshot `ChatGroup` dan upsert berdasarkan ID. |
| `listMessages(groupId)` | Hanya pesan grup tersebut dalam urutan insertion/percakapan stabil. |
| `saveMessage(message)` | Upsert berdasarkan ID tanpa memindahkan posisi pesan lama. |
| `listAgents()` / `listModels()` | Konfigurasi snapshot; key provider hanya untuk pemanggilan LLM. |
| `saveWarning(item)` | Persist `WarningNoteItem` sebelum telemetry dipublikasikan. |
| `saveUsage(item)` | Persist usage; `estimatedCostIdr` saat ini 0 karena belum ada tarif. |

Gunakan transaksi/penulisan durable pada adapter produksi. `planApproved` dan status
proposal disimpan terpisah secara konservatif: bila crash terjadi di tengah approval,
ketidakcocokan flag/status menutup izin implementasi. Tidak ada transaksi lintas metode
atau pemulihan otomatis status yang tidak cocok pada port minimal ini.

## Planning dan execution

`chat:send` menyimpan pesan pengguna dan mempertahankan approval yang masih valid:
flag grup harus true dan proposal terkini harus berstatus approved. Tanpa mention,
chat yang approved menjalankan execution cycle lead; selain itu lead mengarahkan
product untuk diskusi. Product dapat bertanya lanjut tanpa proposal.
`request_research({ question })` menjalankan research dalam fase read-only; hasilnya
dikembalikan ke product sebelum model melanjutkan.

Hanya function call `propose_plan({ title, steps: [{ title, assignedTo }] })` oleh product
pada fase planning yang menghasilkan `PlanProposal` baru. Code fence dan handoff teks
tidak dieksekusi. Proposal pending dipersist sebagai `ChatMessage.planProposal` dan
gate grup menjadi false. Proposal baru menggantikan pending sebelumnya dan menutup
izin implementasi sampai approval baru. Assignment harus menunjuk agent/role/handle
yang aktif.

`plan:decide` memvalidasi grup, ID proposal **terkini**, status pending, dan gate grup.
Approval salah grup, ID lama, dan duplikat ditolak. Revisi mempersist
`revision_requested`, meneruskan note ke lead/product (dan konteks research), lalu
menunggu proposal dengan ID baru. Tidak ada proposal palsu jika product butuh klarifikasi.
Approval dapat diterima oleh instance baru setelah restart melalui pesan/grup repository.

Mention pengguna `@handle`, `@role`, dan `@all` diproses berurutan dan dedup berdasarkan
agent ID; hanya agent enabled yang dipilih. Mention di content diproses dahulu, lalu
entry `mentions` yang belum terpilih. `@all` memakai urutan lead, product, research,
frontend, coder, security, reviewer; custom tidak masuk `@all`. Core role duplikat pada
routing role/`@all` ditolak. Manual frontend/coder mendapat fase execution hanya jika
approval masih valid ketika agent tersebut mulai. Agent lain berdiskusi read-only;
product dapat mengusulkan plan baru. Approval diperiksa ulang sebelum builder berikutnya
dan setiap tool mutation. Proposal pending tidak dapat menaikkan fase melalui flag grup
saja. Mention manual tidak memicu replan product otomatis. Agent tidak dapat mengalihkan
role lewat balasan teks.

Setelah approval, lead wajib memakai
`delegate_work({ ui: boolean, validationCommands: string[] })`. UI menjalankan frontend
lalu coder secara berurutan. CLI/backend melewati frontend. Pada mention manual,
builder berjalan sesuai urutan mention sekali, lalu lead menentukan validation commands
untuk audit/review; builder awal tidak diulang. Role/model wajib divalidasi sebelum
manual writes. Security wajib memberi
`audit_findings({ findings: [{ severity, title, description }] })`, termasuk array kosong
jika nihil. Severity wajib string `info`, `warning`, atau `critical`; batch invalid
ditolak sebelum ada warning dipersist atau diterbitkan sebagai `telemetry:warning`.
Audit hanya dianggap selesai setelah function call valid.

Reviewer selalu menjalankan validation commands lewat `ToolPort.execute(run_terminal)`
terlebih dahulu. Model reviewer dapat membaca file atau menambah pemeriksaan terminal,
tetapi tidak dapat menulis file. Exit code/status nyata menentukan kelulusan, termasuk
perintah yang ditolak atau adapter yang gagal; klaim model tidak menggantikannya.
Kegagalan build/test mengembalikan pekerjaan ke builder maksimal **dua** repair otomatis,
dengan audit dan review ulang setiap iterasi (maksimal tiga review). Semua hasil lama
tetap berada di transkrip. Laporan lead terakhir menyertakan status, cumulative diffs,
exit codes. Jika product membuat proposal baru setelah manual writes, audit/review
berjalan read-only, terminal/repair ditahan, dan laporan berstatus `AWAITING_APPROVAL`.
Setiap cycle chat/approval/revisi yang selesai, termasuk diskusi read-only, mengirim
tepat satu event `notify:sound` dengan alasan `agent_reply`.

## Izin tool dan kontrak abort

| Fase/role | Tool yang diizinkan |
| --- | --- |
| Planning semua role | `list_files`, `read_file`, `search_text`; product juga research/proposal functions. |
| Execution semua role | `list_files`, `read_file`, `search_text` tanpa approval; tambahan sesuai role di bawah. |
| Execution frontend/coder | `write_file`, `patch_file`, `run_terminal`; wajib current plan approved. |
| Execution lead | `delegate_work`; tidak punya hak tulis/terminal. |
| Execution reviewer | `run_terminal`; wajib current plan approved. |
| Audit security | `list_files`, `read_file`, `search_text`, `audit_findings`; tanpa writes/terminal. |
| Review reviewer | `list_files`, `read_file`, `search_text`, `run_terminal`; wajib current plan approved untuk terminal. |
| Final summary | Tanpa tools. |

Pengecekan terjadi di dispatcher, bukan hanya prompt/schema. Semua file request menerima
path absolut di dalam `group.directoryPath`, dan setiap operasi menerima `groupId`, cwd,
serta `AbortSignal`. `patch_file` memakai `{ path, search, replace }`; adapter menentukan
replace exact dan melaporkan error jika target tidak cocok. File tool mengembalikan
`{ kind: 'file', content, fileDiffs? }`, dengan angka additions/deletions nyata dari adapter.
Terminal mengembalikan `{ kind: 'terminal', stdout, stderr, exitCode }` setelah proses
selesai, dan memanggil `context.onOutput('stdout' | 'stderr', chunk)` selama proses.

`search_text` menerima `{ query, paths?, caseSensitive? }`: pencarian literal rekursif,
default case-insensitive dari root workspace. `content` berisi JSON
`{ matches: [{ path, line, text }], truncated }`, dengan path relatif dan nomor baris
mulai dari 1. Batas: 100 hasil, 1000 karakter per baris, file UTF-8 maksimal 1 MiB,
10.000 entri dan total pembacaan 32 MiB. `truncated` menandai hasil atau pemindaian
yang dibatasi. `node_modules`, `.git`, `dist`, file biner, dan direktori symlink/junction
dilewati; path eksplisit yang keluar sandbox atau melewati link ditolak.

System prompt dan deskripsi `run_terminal` menyertakan OS/shell engine (Windows
`cmd.exe`, atau shell default Node `/bin/sh` pada Linux/macOS). Jika command Windows
gagal dengan `is not recognized as an internal or external command`, payload tool
menambahkan `hint` agar model beralih ke tool internal atau perintah Windows.

Mode `safe` membuat `TerminalExecution` waiting_approval, lalu menunggu
`terminal:decide` dengan pasangan group/exec ID tepat. Mode `auto` melewati approval
terminal, **tetap memerlukan approval plan**. Stop diproses di luar antrean, membatalkan
SSE, pending approval, waiting queue, serta signal tool aktif. Streaming messages
difinalisasi `isStreaming: false`; activity kembali idle pada success/error/abort.
Callback model terlambat dan output terminal setelah completion/abort diabaikan.

Penolakan terminal oleh pengguna menghentikan cycle: sisa tool calls, worker berikutnya,
validation commands berikutnya, serta repair otomatis tidak dijalankan. Laporan akhir
lead menyatakan `FAILED` dengan terminal `rejected`, lalu satu notifikasi `agent_reply`.
Penolakan ini tidak diperlakukan sebagai kegagalan build yang boleh diulang otomatis.

Adapter tool produksi **wajib**:

1. Menjaga sandbox filesystem sesungguhnya: realpath, symlink/junction, namespace/device,
   dan race setelah pengecekan. Validasi lexical modul menolak traversal `..`, drive lain,
   drive-relative, UNC di luar grup, Windows ADS/device serta file di luar cwd.
2. Menjaga sandbox/izin terminal. Sebuah command shell bisa mengakses luar cwd; cwd dan
   pemeriksaan lexical path bukan sandbox command. Terapkan kebijakan shell/OS host.
3. Meneruskan abort ke subprocess dan menghentikan **seluruh process tree**, termasuk
   shell/child process. Jangan resolve/reject sebelum seluruh proses berhenti dan semua
   handle/writes selesai. Terapkan timeout pada adapter jika diperlukan.
4. Tidak melakukan operasi fire-and-forget, dan tidak mengirim callback setelah settle.
   Orchestrator tidak memakai `Promise.race` untuk tool, sehingga tool resistan abort
   tetap memegang lock dan tidak overlap dengan giliran berikutnya.

Error tool disimpan di transkrip dan dikembalikan ke model sebagai hasil tool. Error
provider/adapter mentah tidak diterbitkan; stdout/stderr normal adalah data operasi
yang tetap perlu kebijakan redaksi host jika berpotensi memuat rahasia.

## Streaming OpenAI compatible

Base URL dapat berupa origin, path `/v1`, atau endpoint `/v1/chat/completions` lengkap.
Prefix deployment juga didukung. Request mengirim Authorization Bearer, `modelId`,
`stream: true`, function schemas plain object, serta `stream_options.include_usage`.
Reasoning `off` dipetakan ke **`reasoning_effort: 'none'`**; low/medium/high dikirim
persis. `supportedReasoning` harus cocok dengan kemampuan provider; provider yang
tidak menerima `none` perlu adapter/config yang sesuai, bukan default medium diam-diam.

Parser memakai decoder UTF-8 streaming, CRLF/LF, multiline data, arbitrary byte chunks,
assembler tool calls berdasarkan index, usage-only chunk, serta `[DONE]`. Completion
harus mempunyai finish reason sukses dan marker DONE. Length/content_filter/error,
JSON/schema rusak, tool arguments tidak lengkap, UTF-8 rusak, dan koneksi terpotong
ditolak. Limit stream 8 MiB, maksimum 32 tool calls per round, dan 8 rounds default
(opsi 1–32). Abort signal diteruskan ke fetch dan reader segera dibatalkan, termasuk
abort sebelum response tersedia. Cleanup `reader.cancel()` sesudah `[DONE]` maupun
`response.body.cancel()` pada HTTP error tetap dapat diputus oleh abort, meskipun
promise cancel provider belum settle. Pesan dan activity engine difinalisasi, lalu
lock dilepas. Pengecualian ini hanya untuk model stream read-only; tool effects tetap
wajib ditunggu sampai settle sesuai kontrak adapter.

## Menjalankan pengujian

Node 24 menyediakan native type stripping; tidak membutuhkan tsx, SDK, jaringan luar,
provider key, shell nyata, atau database. Dua pengujian HTTP memakai server localhost.
Dari root repository di PowerShell:

```powershell
$orchestratorTests = @(Get-ChildItem engine/orchestrator -Filter '*.test.ts' | ForEach-Object FullName)
node --experimental-strip-types --test @orchestratorTests
```

Atau sebutkan lima file secara eksplisit:

```powershell
node --experimental-strip-types --test engine/orchestrator/turnManager.test.ts engine/orchestrator/openAiStream.test.ts engine/orchestrator/toolPolicy.test.ts engine/orchestrator/guildEngine.test.ts engine/orchestrator/engineControls.test.ts
```

Typecheck memakai dependencies engine yang telah terpasang, dari direktori `engine/`:

```powershell
npx --no-install tsc --noEmit
```

Tes mencakup FIFO/concurrency, throwing turn, abort-resistant lock, routing, current-plan
approval/revision/restart, preapproval denial, clarification, safe approve/reject/stop,
real reviewer-port exit status dan dua repair, audit/summary denial, error cleanup,
stale callbacks, SSE fragmentation/tool calls/usage/error/abort, scope Windows/POSIX,
serta HTTP SSE → tool invocation → event protocol.

## Gap integrasi produksi

- Belum ada server entrypoint/WebSocket wiring atau adapter konkret `engine/db` dan
  `engine/tools`. Sambungkan port setelah merge; jangan mengganti port dengan fixture.
- Host masih perlu autentikasi, validasi payload union, lifecycle/shutdown stop semua grup,
  queue/backpressure transport, sandbox OS, process-tree termination, dan persistence durable.
- `context:compact` ditolak secara eksplisit sampai ada kontrak kompaksi repository yang
  menjaga proposal/pesan. Tidak ada pemotongan konteks otomatis, pengolahan lampiran
  multimodal, rate limiter provider, harga token, atau retry HTTP otomatis.
- Pending plan durable dapat disetujui setelah restart. Execution yang terputus, terminal
  waiting_approval dari proses lama, serta streaming yang ditinggalkan crash tidak
  dilanjutkan otomatis. Host perlu rekonsiliasi crash; jalankan diskusi/plan baru untuk
  memulai ulang. Instance baru menolak exec ID lama.
- Unit/integration tests membuktikan orchestration dengan fake tool port. Keamanan OS,
  SQL durability, hasil build proyek nyata, dan terminasi process tree harus diuji lagi
  pada adapter produksi. Tidak ada klaim server sudah tersambung atau build aplikasi
  pengguna sudah dijalankan oleh fixture ini.
