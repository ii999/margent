import {
  AudioLinesIcon,
  BookOpenIcon,
  CheckIcon,
  CircleAlertIcon,
  EllipsisIcon,
  HandIcon,
  LoaderCircleIcon,
  MicIcon,
  MicOffIcon,
  PhoneOffIcon,
  SquareIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { AppContext } from "../../App.js";
import { Button } from "../../components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../components/ui/dialog.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.js";
import { useT } from "../../i18n/i18n.js";
import { voiceChoice, voiceModelNames } from "../../voice-preferences.js";
import { VoiceCall, type VoiceState, type VoiceReader } from "./call.js";

export type VoiceMode = "closed" | "opening" | "prompt" | "active" | "ended";

interface Props {
  app: AppContext;
  reader: Omit<VoiceReader, "versionId"> & { versionId: string | undefined };
  readOnly: boolean;
  selection: string | undefined;
  onClear: () => void;
  onMode: (mode: VoiceMode) => void;
  onSettings: () => void;
  mode: VoiceMode;
}

function isStarting(phase: VoiceState["phase"]) {
  return phase === "permission" || phase === "connecting";
}

export function LiveVoice({
  app,
  reader,
  readOnly,
  selection,
  onClear,
  onMode,
  onSettings,
  mode,
}: Props) {
  const t = useT();
  const { agent, preferences, setPreferences } = app;
  const { model, providerName, speaker, authorized, hasCredential } = voiceChoice(
    preferences,
    agent.status,
  );
  const [state, setState] = useState<VoiceState>();
  const active = useRef<VoiceCall | undefined>(undefined);
  const level = useRef<HTMLSpanElement>(null);
  const current = useRef(reader);
  current.current = reader;
  const offline = app.offline || app.connectionState !== "connected";
  const blocked = offline
    ? "voice.offline"
    : readOnly
      ? "voice.readOnly"
      : !reader.versionId
        ? "voice.error.document"
        : undefined;
  const access = agent.failed
    ? "voice.statusUnavailable"
    : agent.status && (!hasCredential || !agent.status.model)
      ? "voice.error.configuration"
      : undefined;
  const checking = !blocked && !agent.failed && !agent.status;

  const end = () => {
    active.current?.close();
    onMode("closed");
  };

  const begin = () => {
    if (blocked || access || checking || !reader.versionId || active.current || document.hidden)
      return;
    const session = new VoiceCall(
      {
        ...reader,
        versionId: reader.versionId,
        context: () => current.current.context(),
        turn: (direction, signal) => current.current.turn(direction, signal),
      },
      model,
      speaker,
      (next) => {
        setState(next);
        if (next.error) {
          active.current = undefined;
          onMode(isStarting(next.phase) ? "prompt" : "ended");
        }
      },
      (n) => level.current?.style.setProperty("--level", String(n)),
    );
    active.current = session;
    onMode("active");
    // Pin an implicit choice even if credentials change while the system permission sheet is open.
    if (!preferences.voiceModel) setPreferences({ voiceModel: model });
    session.start(() => {
      if (!authorized) setPreferences({ voiceAuthorized: true });
    });
  };

  // Only a reader action enters "opening". A settings update or reconnect cannot start a call.
  // Run in the gesture's commit so Web Audio can start before transient activation expires.
  useLayoutEffect(() => {
    if (mode === "closed") {
      active.current?.close();
      active.current = undefined;
      if (state) setState(undefined);
    } else if (mode === "opening") {
      if (document.hidden) end();
      else if (!checking) {
        if (blocked || access || !authorized) {
          setState(undefined);
          onMode("prompt");
        } else begin();
      }
    } else if (blocked && active.current) {
      active.current.close();
      active.current = undefined;
      setState(
        (previous) => previous && { ...previous, error: offline ? "connection" : "document" },
      );
      onMode("ended");
    }
  });
  useEffect(() => () => active.current?.close(), []);
  useEffect(() => {
    if (mode !== "opening") return;
    const hidden = () => {
      if (document.hidden) onMode("closed");
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [mode, onMode]);
  useLayoutEffect(() => {
    active.current?.setSpeaker(speaker);
  }, [speaker]);
  useEffect(() => {
    active.current?.syncContext();
  }, [selection, reader.sourceId, reader.versionId]);

  if (mode === "closed") return null;
  if (mode === "opening" || mode === "ended") {
    const ended = mode === "ended";
    const Icon = ended ? CircleAlertIcon : LoaderCircleIcon;
    const label = t(ended ? "voice.stopped" : "voice.checking");
    return (
      <div className="voice-anchor">
        <button
          type="button"
          className="voice-indicator"
          data-voice-state={mode}
          aria-label={ended ? label : t("voice.cancel")}
          title={label}
          aria-haspopup={ended ? "dialog" : undefined}
          onClick={() => {
            if (ended) onMode("prompt");
            else end();
          }}
        >
          {!ended && <VoiceStartup progress={label} />}
          <span className="voice-mark" aria-hidden="true">
            <Icon />
          </span>
          <span role="status" className="sr-only">
            {label}
          </span>
        </button>
      </div>
    );
  }
  if (mode === "prompt") {
    const error = state?.error;
    const title = !state?.error
      ? "reader.voice"
      : isStarting(state.phase)
        ? "voice.startFailed"
        : "voice.stopped";
    const issue = blocked ?? (error ? (`voice.error.${error}` as const) : access);
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) end();
        }}
      >
        <DialogContent className="voice-dialog max-w-[398px]" closeLabel={t("action.close")}>
          <DialogTitle className="flex items-center gap-2">
            <AudioLinesIcon className="size-5 text-accent" aria-hidden="true" />
            {t(title)}
          </DialogTitle>
          <DialogDescription role={issue ? "alert" : undefined}>
            {issue ? (
              t(issue, { provider: providerName })
            ) : (
              <>
                <span className="block text-warn">{t("voice.cost")}</span>
                <span className="mt-2 block">
                  {t("voice.privacy", { provider: providerName, model: voiceModelNames[model] })}
                </span>
              </>
            )}
          </DialogDescription>
          {!issue && selection && <Selection text={selection} onClear={onClear} />}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!blocked && (
              <Button
                variant="ghost"
                className="mr-auto min-h-11 text-accent"
                onClick={() => {
                  end();
                  onSettings();
                }}
              >
                {t("voice.settings")}
              </Button>
            )}
            {blocked && (
              <Button variant="ghost" className="min-h-11" onClick={end}>
                {t("action.close")}
              </Button>
            )}
            {!blocked &&
              (issue ? (
                <Button
                  className="min-h-11"
                  onClick={() => {
                    setState(undefined);
                    if (access) agent.refresh();
                    onMode("opening");
                  }}
                >
                  {t(error ? "voice.retry" : "voice.recheck")}
                </Button>
              ) : (
                <Button className="min-h-11 gap-2" onClick={begin} disabled={checking}>
                  <MicIcon aria-hidden="true" />
                  {t(checking ? "voice.checking" : "voice.start")}
                </Button>
              ))}
          </div>
        </DialogContent>
      </Dialog>
    );
  }
  if (!state) return null;
  return (
    <VoiceIndicator
      state={state}
      session={active}
      level={level}
      onClear={selection ? onClear : undefined}
      onSpeaker={() => {
        setPreferences({ voiceSpeaker: !state.speaker });
      }}
      onEnd={end}
    />
  );
}

function Selection({ text, onClear }: { text: string; onClear: () => void }) {
  const t = useT();
  return (
    <div className="voice-quote">
      <q className="min-w-0 truncate">{text}</q>
      <Button
        variant="ghost"
        size="icon"
        className="size-11 shrink-0 rounded-full"
        aria-label={t("voice.clearSelection")}
        onClick={onClear}
      >
        <XIcon />
      </Button>
    </div>
  );
}

function indication({ phase, muted, task, notice, route }: VoiceState) {
  if (phase === "permission" || phase === "connecting" || phase === "resuming") return phase;
  if (route === "switching") return "switching";
  if (muted) return "muted";
  if (phase === "speaking") return phase;
  if (notice) return notice;
  return task ? "agent" : phase;
}

const marks = {
  permission: LoaderCircleIcon,
  connecting: LoaderCircleIcon,
  resuming: LoaderCircleIcon,
  switching: LoaderCircleIcon,
  listening: null,
  hearing: null,
  muted: MicOffIcon,
  speaking: Volume2Icon,
  thinking: EllipsisIcon,
  turning: BookOpenIcon,
  agent: BookOpenIcon,
  saved: CheckIcon,
  pageMoved: CheckIcon,
  cancelled: CheckIcon,
  boundary: CircleAlertIcon,
  missed: CircleAlertIcon,
  taskFailed: CircleAlertIcon,
  unverifiedLink: CircleAlertIcon,
  busy: CircleAlertIcon,
};

/** The trigger's live region already announces each change to screen readers. */
function VoiceStartup({
  progress,
  folding,
  onFold,
}: {
  progress: string | undefined;
  folding?: boolean;
  onFold?: () => void;
}) {
  const t = useT();
  const Icon = progress === undefined ? AudioLinesIcon : LoaderCircleIcon;
  return (
    <span
      className="voice-startup"
      data-folding={folding ? "" : undefined}
      aria-hidden="true"
      onTransitionEnd={(event) => {
        if (folding && event.target === event.currentTarget && event.propertyName === "opacity")
          onFold?.();
      }}
    >
      <span className="voice-startup-pill">
        <Icon />
        <span>{progress ?? t("voice.started")}</span>
      </span>
    </span>
  );
}

function VoiceIndicator({
  state,
  session,
  level,
  onClear,
  onSpeaker,
  onEnd,
}: {
  state: VoiceState;
  session: React.RefObject<VoiceCall | undefined>;
  level: React.RefObject<HTMLSpanElement | null>;
  onClear: (() => void) | undefined;
  onSpeaker: () => void;
  onEnd: () => void;
}) {
  const t = useT();
  const statusId = useId();
  const [startup, setStartup] = useState<"show" | "fold" | "done">("show");
  const finishStartup = () => {
    setStartup("done");
  };
  const { phase, muted, speaker, task, activity } = state;
  const status = indication(state);
  const Mark = marks[status];
  const label = status === "agent" && activity ? t(`voice.tool.${activity}`) : t(`voice.${status}`);
  const deviceHint = state.route === "direct" ? t("voice.direct") : undefined;
  const waiting = isStarting(phase);
  useEffect(() => {
    if (waiting || startup !== "show") return;
    if (status !== "listening") {
      // Make room for the live status when the reader speaks immediately.
      setStartup("fold");
      return;
    }
    const timer = window.setTimeout(() => {
      setStartup("fold");
    }, 1500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [waiting, startup, status]);
  const interruptible =
    phase === "speaking" ||
    (state.model === "gpt-realtime-2.1" && !waiting && phase !== "listening");
  const Mic = muted ? MicOffIcon : MicIcon;
  const Speaker = speaker ? Volume2Icon : VolumeXIcon;
  return (
    <DropdownMenu modal={false} onOpenChange={finishStartup}>
      <div className="voice-anchor">
        <DropdownMenuTrigger
          className="voice-indicator"
          data-voice-state={status}
          aria-label={t("voice.controls")}
          aria-describedby={statusId}
          title={deviceHint ? `${label} · ${deviceHint}` : label}
        >
          {startup !== "done" && (
            <VoiceStartup
              progress={waiting ? label : undefined}
              folding={startup === "fold"}
              onFold={finishStartup}
            />
          )}
          <span className="voice-mark" ref={level} aria-hidden="true">
            {Mark ? (
              <Mark />
            ) : (
              <>
                <i />
                <i />
                <i />
                <i />
                <i />
              </>
            )}
          </span>
        </DropdownMenuTrigger>
      </div>
      <span className="sr-only" role="status" id={statusId}>
        {label}
      </span>
      <DropdownMenuContent side="top" align="end" sideOffset={0} className="voice-menu">
        <DropdownMenuLabel className="text-ink2">
          {label}
          {deviceHint && (
            <span className="mt-1 block whitespace-normal font-normal">{deviceHint}</span>
          )}
        </DropdownMenuLabel>
        {onClear && (
          <DropdownMenuItem onSelect={onClear}>
            <XIcon />
            {t("voice.clearSelection")}
          </DropdownMenuItem>
        )}
        {task && (
          <DropdownMenuItem onSelect={() => session.current?.cancelWork()}>
            <SquareIcon />
            {t("voice.cancelWork")}
          </DropdownMenuItem>
        )}
        {interruptible && (
          <DropdownMenuItem onSelect={() => session.current?.interrupt()}>
            <HandIcon />
            {t("voice.interrupt")}
          </DropdownMenuItem>
        )}
        {!waiting && (
          <>
            <DropdownMenuItem onSelect={() => session.current?.toggleMic()}>
              <Mic />
              {t(muted ? "voice.unmute" : "voice.mute")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onSpeaker}>
              <Speaker />
              {t(speaker ? "voice.silence" : "voice.unsilence")}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem className="text-warn [&_svg]:text-warn" onSelect={onEnd}>
          <PhoneOffIcon />
          {t("reader.endVoice")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
