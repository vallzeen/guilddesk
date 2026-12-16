import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientWsEvent, EngineWsEvent } from "../../shared/protocol";
import { ENGINE_WS_URL } from "./engineApi";

export type WsConnectionStatus = "connecting" | "connected" | "disconnected";

export interface UseGuildSocketOptions {
  url?: string;
  onEvent: (event: EngineWsEvent) => void;
}

export function useGuildSocket({
  url = ENGINE_WS_URL,
  onEvent,
}: UseGuildSocketOptions) {
  const [status, setStatus] = useState<WsConnectionStatus>("connecting");
  const wsRef = useRef<WebSocket | null>(null);
  const onEventRef = useRef(onEvent);
  const reconnectTimerRef = useRef<number | null>(null);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      setStatus("connecting");

      try {
        const socket = new WebSocket(url);
        wsRef.current = socket;

        socket.onopen = () => {
          if (disposed) return;
          setStatus("connected");
        };

        socket.onmessage = (evt) => {
          if (disposed) return;
          try {
            const parsed = JSON.parse(String(evt.data)) as EngineWsEvent;
            if (parsed && typeof parsed.type === "string") {
              onEventRef.current(parsed);
            }
          } catch {
            // Ignore malformed non-JSON frames
          }
        };

        socket.onerror = () => {
          // onclose handles reconnect
        };

        socket.onclose = () => {
          if (disposed) return;
          wsRef.current = null;
          setStatus("disconnected");
          reconnectTimerRef.current = window.setTimeout(connect, 3000);
        };
      } catch {
        setStatus("disconnected");
        reconnectTimerRef.current = window.setTimeout(connect, 3000);
      }
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [url]);

  const sendEvent = useCallback((event: ClientWsEvent): boolean => {
    const socket = wsRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(event));
      return true;
    }
    return false;
  }, []);

  return { status, sendEvent };
}
