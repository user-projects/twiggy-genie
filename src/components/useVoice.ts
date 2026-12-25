"use client";
import { useEffect, useRef, useState } from "react";

/** Speech in and out with the browser's own engines: no audio leaves through our server and nothing to pay for. */
export function useVoice(onHeard: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const recognition = useRef<any>(null);
  const spokeLast = useRef(false); // reply aloud only when the user spoke
  const heard = useRef(onHeard);
  heard.current = onHeard;

  useEffect(() => {
    const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    if (!SR) return;
    setSupported(true);
    const r = new SR();
    r.lang = "en-IN"; // understands Indian English and most romanised Hindi
    r.interimResults = false;
    r.onresult = (e: any) => { spokeLast.current = true; heard.current(e.results[0][0].transcript); };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    recognition.current = r;
    return () => { r.abort(); speechSynthesis?.cancel(); };
  }, []);

  return {
    supported, listening,
    toggle() {
      if (listening) return recognition.current.stop();
      speechSynthesis.cancel();
      try { recognition.current.start(); setListening(true); } catch { /* already started */ }
    },
    typed() { spokeLast.current = false; },
    speak(text: string) {
      if (!spokeLast.current || !("speechSynthesis" in window)) return;
      const s = new SpeechSynthesisUtterance(text.replace(/₹(\d+)/g, "$1 rupees").replace(/TG-\w+/g, "").replace(/×/g, ""));
      s.lang = "en-IN";
      speechSynthesis.speak(s);
    },
  };
}
