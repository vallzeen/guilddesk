import { useEffect, useRef, useState } from "react";
import { Bell, Check, Music2, Play, Upload, Volume2, VolumeX } from "lucide-react";
import type { NotificationSettings } from "../../../shared/protocol";
import { fetchNotifications, saveNotifications } from "../../lib/engineApi";
import { readStored, writeStored } from "./storage";

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true,
  soundPreset: "chime",
  volume: 65,
  notifyOnAgentReply: true,
  notifyOnApprovalNeeded: true,
};

export function playNotification(settings: NotificationSettings, customUrl?: string): void {
  if (!settings.enabled || settings.volume <= 0) return;
  if (settings.soundPreset === "custom") {
    if (customUrl) {
      const audio = new Audio(customUrl);
      audio.volume = settings.volume / 100;
      void audio.play().catch((error: unknown) => console.error("Unable to play notification audio", error));
    }
    return;
  }

  const AudioContextConstructor = window.AudioContext;
  if (!AudioContextConstructor) return;
  const context = new AudioContextConstructor();
  const notes: Record<"chime" | "pop" | "ping", number[]> = {
    chime: [659.25, 830.61],
    pop: [523.25],
    ping: [987.77],
  };
  const frequencies = notes[settings.soundPreset];
  frequencies.forEach((frequency, index) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const startAt = context.currentTime + index * 0.13;
    oscillator.type = settings.soundPreset === "pop" ? "triangle" : "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.exponentialRampToValueAtTime(Math.max(settings.volume / 100 * 0.18, 0.001), startAt + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.32);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(startAt);
    oscillator.stop(startAt + 0.34);
  });
  window.setTimeout(() => void context.close(), 700);
}

export function NotificationsPage() {
  const [settings, setSettings] = useState<NotificationSettings>(
    () => readStored("guilddesk.notifications", DEFAULT_NOTIFICATION_SETTINGS),
  );
  const [customUrl, setCustomUrl] = useState("");
  const [customName, setCustomName] = useState(settings.customAudioPath?.split(/[\\/]/).pop() ?? "");
  const [saved, setSaved] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void fetchNotifications().then((remote) => {
      if (!active || !remote) return;
      setSettings(remote);
      if (remote.customAudioPath) {
        setCustomName(remote.customAudioPath.split(/[\\/]/).pop() ?? "");
      }
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    writeStored("guilddesk.notifications", settings);
  }, [settings]);

  useEffect(() => () => {
    if (customUrl) URL.revokeObjectURL(customUrl);
  }, [customUrl]);

  function update<K extends keyof NotificationSettings>(key: K, value: NotificationSettings[K]) {
    setSettings((current) => {
      const next = { ...current, [key]: value };
      void saveNotifications(next);
      return next;
    });
    setSaved(false);
  }

  function selectAudio(file?: File) {
    if (!file) return;
    if (!/\.(mp3|wav)$/i.test(file.name)) {
      window.alert("Pilih file audio .mp3 atau .wav.");
      return;
    }
    if (customUrl) URL.revokeObjectURL(customUrl);
    setCustomUrl(URL.createObjectURL(file));
    setCustomName(file.name);
    update("soundPreset", "custom");
    update("customAudioPath", file.name);
  }

  return (
    <div className="settings-layout">
      <div className="settings-main">
        <section className="panel notification-main-panel">
          <div className="panel-heading">
            <div className="panel-icon purple"><Bell size={18} /></div>
            <div><h2>Preferensi suara</h2><p>Personalisasi audio notifikasi workspace Anda.</p></div>
            <label className="switch" aria-label="Aktifkan suara notifikasi">
              <input type="checkbox" checked={settings.enabled} onChange={(event) => update("enabled", event.target.checked)} />
              <span className="switch-track" />
            </label>
          </div>
          <div className={`notification-controls ${settings.enabled ? "" : "is-disabled"}`}>
            <div className="field-label-row"><label>Nada notifikasi</label><span className="field-hint">Pilih suara yang paling sesuai</span></div>
            <div className="preset-grid">
              {([
                { id: "chime", title: "Chime", detail: "Lembut & hangat", glyph: "♫" },
                { id: "pop", title: "Pop", detail: "Singkat & ringan", glyph: "◉" },
                { id: "ping", title: "Ping", detail: "Jelas & fokus", glyph: "⌁" },
              ] as const).map((preset) => (
                <button
                  type="button"
                  key={preset.id}
                  className={`preset-card ${settings.soundPreset === preset.id ? "selected" : ""}`}
                  onClick={() => update("soundPreset", preset.id)}
                  disabled={!settings.enabled}
                >
                  <span className="preset-glyph">{preset.glyph}</span>
                  <span className="preset-copy"><strong>{preset.title}</strong><small>{preset.detail}</small></span>
                  {settings.soundPreset === preset.id && <Check size={16} className="preset-check" />}
                </button>
              ))}
            </div>
            <div className="custom-audio-row">
              <input
                ref={fileInput}
                type="file"
                accept=".mp3,.wav,audio/mpeg,audio/wav"
                className="visually-hidden"
                onChange={(event) => selectAudio(event.currentTarget.files?.[0])}
              />
              <button type="button" className={`custom-audio-button ${settings.soundPreset === "custom" ? "selected" : ""}`} onClick={() => fileInput.current?.click()} disabled={!settings.enabled}>
                <span className="custom-audio-icon"><Music2 size={17} /></span>
                <span><strong>{customName || "Gunakan audio kustom"}</strong><small>MP3 atau WAV, pilih dari perangkat</small></span>
                <Upload size={16} className="upload-icon" />
              </button>
            </div>
            <div className="volume-control">
              <div className="field-label-row"><label htmlFor="volume">Volume</label><span className="volume-value">{settings.volume}%</span></div>
              <div className="volume-slider-row">
                {settings.volume === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}
                <input id="volume" type="range" min="0" max="100" value={settings.volume} onChange={(event) => update("volume", Number(event.currentTarget.value))} disabled={!settings.enabled} style={{ "--range-progress": `${settings.volume}%` } as React.CSSProperties} />
                <span className="volume-max">100%</span>
              </div>
            </div>
            <button type="button" className="button-secondary preview-button" onClick={() => playNotification(settings, customUrl)} disabled={!settings.enabled || (settings.soundPreset === "custom" && !customUrl)}>
              <Play size={15} fill="currentColor" /> Putar pratinjau
            </button>
          </div>
        </section>

        <section className="panel trigger-panel">
          <div className="panel-heading trigger-heading">
            <div className="panel-icon blue"><Bell size={18} /></div>
            <div><h2>Pemicu notifikasi</h2><p>Pilih aktivitas yang akan memutar suara.</p></div>
          </div>
          <label className="trigger-row">
            <span className="trigger-icon agent-trigger">↗</span>
            <span className="trigger-copy"><strong>Saat agent membalas</strong><small>Diberi tahu saat agent mengirim pesan baru.</small></span>
            <input type="checkbox" className="checkbox" checked={settings.notifyOnAgentReply} onChange={(event) => update("notifyOnAgentReply", event.target.checked)} />
          </label>
          <label className="trigger-row">
            <span className="trigger-icon approval-trigger">⌑</span>
            <span className="trigger-copy"><strong>Persetujuan Safe Mode diperlukan</strong><small>Diberi tahu saat tindakan menunggu persetujuan Anda.</small></span>
            <input type="checkbox" className="checkbox" checked={settings.notifyOnApprovalNeeded} onChange={(event) => update("notifyOnApprovalNeeded", event.target.checked)} />
          </label>
        </section>
        <div className="save-status" aria-live="polite">
          <span className="heading-dot" /> {saved ? "Preferensi tersimpan" : "Perubahan tersimpan otomatis"}
          <button className="text-button" onClick={() => setSaved(true)}>Selesai</button>
        </div>
      </div>

      <aside className="settings-aside">
        <section className="panel notification-info-card">
          <div className="info-decoration"><Bell size={24} /></div>
          <div className="eyebrow">TETAP TERHUBUNG</div>
          <h3>Fokus tanpa<br />melewatkan hal penting.</h3>
          <p>Suara notifikasi hanya diputar ketika GuildDesk aktif di perangkat ini.</p>
          <div className="info-divider" />
          <div className="info-note"><span className="online-dot" /> <span>Semua preferensi disimpan secara lokal.</span></div>
        </section>
        <div className="privacy-note"><Volume2 size={15} /><span>Kontrol volume sistem Anda tetap berlaku.</span></div>
      </aside>
    </div>
  );
}
