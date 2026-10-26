"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import Banner from "@/components/Banner";
import ConfirmDialog from "@/components/ConfirmDialog";
import Flag from "@/components/Flag";
import HeroScene from "@/components/HeroScene";
import PauseMenu from "@/components/PauseMenu";
import Scorecard from "@/components/Scorecard";
import Stadium, { type StadiumHandle } from "@/components/Stadium";
import { ApiError, api } from "@/lib/api";
import { TEAM_STYLE, currentInnings } from "@/lib/cricket";
import type { CoinSide, Direction, Length, MatchState, Swing, TeamCode, TossChoice } from "@/types/match";

// Keyboard-first controls. Batting: ← ↑ → play the shot (the moment you press is
// your timing), Enter calls for the next ball. Bowling: 1–5 pick the length, then
// an arrow bowls it — ← outswing, → inswing, ↑ straight, ↓ reverse, S slower.
const SWING_KEYS: Record<string, Swing> = {
  ArrowLeft: "outswing",
  ArrowRight: "inswing",
  ArrowUp: "straight",
  ArrowDown: "reverse",
  s: "slower",
  S: "slower",
};

// Lengths as a pitch map: from the bowler's end the yorker lands nearest the
// batsman (top), the bouncer nearest the bowler (bottom). Colours match the ring
// drawn on the pitch.
const LENGTHS: { value: Length; label: string; short: string; key: string; dot: string; on: string }[] = [
  { value: "yorker", label: "Yorker", short: "Yorker", key: "1", dot: "bg-yellow-400", on: "bg-yellow-400 text-black" },
  { value: "full", label: "Full", short: "Full", key: "2", dot: "bg-sky-400", on: "bg-sky-400 text-black" },
  { value: "good", label: "Good length", short: "Good", key: "3", dot: "bg-green-400", on: "bg-green-400 text-black" },
  { value: "short", label: "Short", short: "Short", key: "4", dot: "bg-orange-400", on: "bg-orange-400 text-black" },
  { value: "bouncer", label: "Bouncer", short: "Bounce", key: "5", dot: "bg-red-400", on: "bg-red-400 text-black" },
];
const LENGTH_KEYS: Record<string, Length> = Object.fromEntries(LENGTHS.map((l) => [l.key, l.value]));

export default function Page() {
  const [match, setMatch] = useState<MatchState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultSeq, setResultSeq] = useState(0);
  const [paused, setPaused] = useState(false);
  const [confirmingSkip, setConfirmingSkip] = useState(false);
  const [lastSwing, setLastSwing] = useState<Swing | null>(null);
  const [bowlLength, setBowlLength] = useState<Length>("good");

  const stadium = useRef<StadiumHandle>(null);
  const matchRef = useRef<MatchState | null>(match);
  const busyRef = useRef(false); // set synchronously, so a held key can't start two balls
  const genRef = useRef(0); // bumped on restart/quit, so a ball still in flight is ignored
  const blockedRef = useRef(false); // a menu or dialog is open
  const bowlLengthRef = useRef<Length>(bowlLength);
  useEffect(() => {
    matchRef.current = match;
  }, [match]);
  useEffect(() => {
    blockedRef.current = paused || confirmingSkip;
  }, [paused, confirmingSkip]);

  const startBusy = useCallback(() => {
    busyRef.current = true;
    setBusy(true);
  }, []);
  const endBusy = useCallback(() => {
    busyRef.current = false;
    setBusy(false);
  }, []);

  // Choose a length (button or 1–5); kept in a ref too so an arrow pressed right
  // after a number key bowls the length just picked.
  const pickLength = useCallback((l: Length) => {
    bowlLengthRef.current = l;
    setBowlLength(l);
  }, []);

  const run = useCallback(async (fn: () => Promise<MatchState>) => {
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong.");
      throw e;
    }
  }, []);

  const activeInnings = match ? currentInnings(match) : null;
  const inPlayPhase = match?.phase === "innings1" || match?.phase === "innings2";
  const userBatting = !!match && match.user_batting && !activeInnings?.complete;
  const userBowling =
    !!match && !!inPlayPhase && !!activeInnings && !activeInnings.complete && activeInnings.batting !== match.user_team;

  // Batting: the computer bowls; the user plays the shot with ← ↑ → as it arrives.
  const playBall = useCallback(async () => {
    const m = matchRef.current;
    const st = stadium.current;
    if (!m || !st || busyRef.current) return;
    const gen = genRef.current;
    startBusy();
    try {
      const withBall = await run(() => api.delivery(m.id));
      const shot = await st.bowl(withBall.pending_delivery!);
      const next = await run(() => api.play(m.id, shot.timing, shot.direction));
      if (gen !== genRef.current) return; // restarted or quit mid-ball
      if (next.last_ball) {
        await st.showResult(next.last_ball);
        setResultSeq((s) => s + 1);
      }
      if (gen === genRef.current) setMatch(next);
    } finally {
      if (gen === genRef.current) endBusy();
    }
  }, [run, startBusy, endBusy]);

  // Bowling: deliver the chosen length with this swing; the computer bats.
  const bowlBall = useCallback(
    async (swing: Swing) => {
      const m = matchRef.current;
      const st = stadium.current;
      if (!m || !st || busyRef.current) return;
      const gen = genRef.current;
      startBusy();
      setLastSwing(swing);
      try {
        await run(() => api.userDelivery(m.id, swing, bowlLengthRef.current));
        const next = await run(() => api.play(m.id, null, "straight"));
        if (gen !== genRef.current) return; // restarted or quit mid-ball
        if (next.last_ball) {
          await st.replay(next.last_ball);
          setResultSeq((s) => s + 1);
        }
        if (gen === genRef.current) setMatch(next);
      } finally {
        if (gen === genRef.current) endBusy();
      }
    },
    [run, startBusy, endBusy],
  );

  // On-screen shot buttons do exactly what the arrow keys do.
  const playShot = useCallback((d: Direction) => stadium.current?.playShot(d), []);

  // Fast-forward the rest of the opponent's innings to the result (the engine
  // won't skip your own). Open the confirmation first; it runs only on "Yes".
  const requestSkip = useCallback(() => setConfirmingSkip(true), []);

  const skipInnings = useCallback(() => {
    setConfirmingSkip(false);
    const m = matchRef.current;
    const inn = m ? currentInnings(m) : null;
    if (!m || !inn || inn.complete || inn.batting === m.user_team) return;
    setPaused(false);
    startBusy();
    run(() => api.simulate(m.id))
      .then((done) => {
        setMatch(done);
        setResultSeq((s) => s + 1);
      })
      .finally(endBusy);
  }, [run, startBusy, endBusy]);

  // Restart: a fresh match with the same team, back to the toss.
  const restart = useCallback(() => {
    const m = matchRef.current;
    if (!m) return;
    genRef.current += 1; // drop any ball still in flight
    setPaused(false);
    setConfirmingSkip(false);
    setError(null);
    startBusy();
    run(() => api.createMatch(m.user_team))
      .then((fresh) => {
        setMatch(fresh);
        setResultSeq(0);
      })
      .finally(endBusy);
  }, [run, startBusy, endBusy]);

  // Quit back to the main menu.
  const quit = useCallback(() => {
    genRef.current += 1; // drop any ball still in flight
    endBusy();
    setPaused(false);
    setConfirmingSkip(false);
    setMatch(null);
    setError(null);
  }, [endBusy]);

  // Esc toggles the pause menu, but only during live play. (Every way out of the
  // menu — resume, skip, restart, quit — clears `paused`, so it never leaks into
  // another phase.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const m = matchRef.current;
      if (m && (m.phase === "innings1" || m.phase === "innings2")) setPaused((p) => !p);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Keyboard. Batting: Enter calls for the next ball (← ↑ → play the shot — the
  // Stadium handles those, so the timing is exact). Bowling: 1–5 pick the length,
  // then an arrow (or S) bowls it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const m = matchRef.current;
      if (!m || blockedRef.current || e.repeat) return;
      const inn = currentInnings(m);
      const live = !!inn && !inn.complete && (m.phase === "innings1" || m.phase === "innings2");
      if (!inn || !live) return;
      if (inn.batting === m.user_team) {
        if (e.key === "Enter") {
          e.preventDefault();
          playBall();
        }
        return;
      }
      const length = LENGTH_KEYS[e.key];
      if (length) {
        pickLength(length);
        return;
      }
      const swing = SWING_KEYS[e.key];
      if (swing) {
        e.preventDefault();
        bowlBall(swing);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playBall, bowlBall, pickLength]);

  if (!match) return <StartScreen onStart={(t) => run(() => api.createMatch(t)).then(setMatch)} error={error} />;

  const inn = currentInnings(match);
  const inPlay = match.phase === "innings1" || match.phase === "innings2";
  const opponentBatting = !!inn && !inn.complete && inn.batting !== match.user_team;

  return (
    <main className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[#06091a] text-white">
      {/* The stadium grows to fill everything above the scorecard. */}
      <div className="relative min-h-0 flex-1">
        {/* interactive follows whose innings it is (and is off while paused) —
            NOT `busy`, which is true for the whole delivery. */}
        <div className="absolute inset-0">
          <Stadium ref={stadium} match={match} interactive={!!userBatting && !paused} />
        </div>

        <Banner result={match.last_ball} seq={resultSeq} />

        {/* Top strip: matchup, free-hit flag, pause and skip. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between p-3">
          <h1 className="rounded-full bg-black/45 px-3 py-1.5 text-sm font-black tracking-tight ring-1 ring-white/10 backdrop-blur">
            <span className="text-blue-300">India</span>
            <span className="mx-1 text-white/40">v</span>
            <span className="text-green-300">Pakistan</span>
          </h1>
          <div className="flex items-center gap-2">
            {match.free_hit && match.phase !== "finished" && (
              <span className="animate-pulse rounded-full bg-fuchsia-600 px-3 py-1.5 text-xs font-bold shadow-lg">
                FREE HIT
              </span>
            )}
            {inPlay && opponentBatting && !paused && (
              <button
                onClick={requestSkip}
                className="pointer-events-auto flex items-center gap-1.5 rounded-full bg-amber-500/90 px-3 py-1.5 text-xs font-bold text-black ring-1 ring-black/10 backdrop-blur transition hover:bg-amber-400"
              >
                Skip ▶▶
              </button>
            )}
            {inPlay && !paused && (
              <button
                onClick={() => setPaused(true)}
                aria-label="Pause"
                className="pointer-events-auto flex items-center gap-1.5 rounded-full bg-black/50 px-3 py-1.5 text-xs font-semibold ring-1 ring-white/20 backdrop-blur transition hover:bg-black/70"
              >
                <span className="text-sm leading-none">❚❚</span> Pause
              </button>
            )}
          </div>
        </div>

        {/* Control dock: compact, mid-right (along the bottom on phones). */}
        <div className="absolute right-3 top-1/2 z-20 flex w-60 -translate-y-1/2 flex-col gap-2 max-sm:inset-x-2 max-sm:bottom-2 max-sm:top-auto max-sm:w-auto max-sm:translate-y-0">
          <Controls
            match={match}
            busy={busy}
            userBatting={!!userBatting}
            userBowling={userBowling}
            lastSwing={lastSwing}
            bowlLength={bowlLength}
            onPickLength={pickLength}
            onNextBall={playBall}
            onShot={playShot}
            onBowl={bowlBall}
            onToss={(c) => run(() => api.toss(match.id, c)).then(setMatch)}
            onElect={(d) => run(() => api.elect(match.id, d)).then(setMatch)}
            onStartMatch={() => run(() => api.startMatch(match.id)).then(setMatch)}
            onNextInnings={() => run(() => api.nextInnings(match.id)).then(setMatch)}
            onPlayAgain={quit}
          />
          {error && (
            <p className="rounded-lg bg-red-500/20 px-3 py-2 text-center text-xs text-red-100 ring-1 ring-red-400/30 backdrop-blur">
              {error}
            </p>
          )}
        </div>

        <PauseMenu
          open={paused}
          match={match}
          canSkip={opponentBatting}
          onResume={() => setPaused(false)}
          onSkip={requestSkip}
          onRestart={restart}
          onQuit={quit}
        />
        <ConfirmDialog
          open={confirmingSkip}
          title="Skip the innings?"
          message="Fast-forward the rest of the opponent's innings to the result. You can't undo this."
          confirmLabel="Yes, skip"
          cancelLabel="No, keep watching"
          onConfirm={skipInnings}
          onCancel={() => setConfirmingSkip(false)}
        />
      </div>

      {/* Scorecard along the bottom, clear of the commentary at the top. */}
      {inn && match.phase !== "finished" && (
        <div className="z-10 shrink-0 px-2 pb-2 pt-1.5 sm:px-3">
          <div className="mx-auto max-w-5xl">
            <Scorecard match={match} innings={inn} />
          </div>
        </div>
      )}
    </main>
  );
}

function Controls(props: {
  match: MatchState;
  busy: boolean;
  userBatting: boolean;
  userBowling: boolean;
  lastSwing: Swing | null;
  bowlLength: Length;
  onPickLength: (l: Length) => void;
  onNextBall: () => void;
  onShot: (d: Direction) => void;
  onBowl: (s: Swing) => void;
  onToss: (c: CoinSide) => Promise<unknown> | void;
  onElect: (d: TossChoice) => void;
  onStartMatch: () => void;
  onNextInnings: () => void;
  onPlayAgain: () => void;
}) {
  const { match, busy, userBatting, userBowling } = props;

  if (match.phase === "toss" || match.phase === "elect" || match.phase === "toss_result") {
    return (
      <TossPanel
        key={match.id}
        match={match}
        busy={busy}
        onToss={props.onToss}
        onElect={props.onElect}
        onStartMatch={props.onStartMatch}
      />
    );
  }

  if (match.phase === "innings_break") {
    const [first] = match.innings;
    return (
      <Panel>
        <p className="text-center text-sm text-white/80">
          Innings break — {match.teams[first.batting].name} made{" "}
          <b className="text-white">
            {first.runs}/{first.wickets}
          </b>
          . Target to chase: <b className="text-amber-300">{match.target}</b>.
        </p>
        <button
          onClick={props.onNextInnings}
          disabled={busy}
          className="w-full rounded-lg bg-amber-500 px-4 py-3 font-bold text-black transition hover:bg-amber-400 disabled:opacity-50"
        >
          Start the chase
        </button>
      </Panel>
    );
  }

  if (match.phase === "finished") {
    return (
      <Panel>
        <div className="text-center">
          <div className="flex justify-center">
            {match.winner ? (
              <Flag team={match.winner} className="h-8 w-12" />
            ) : (
              <span className="text-3xl">🤝</span>
            )}
          </div>
          <p className="mt-1 text-base font-bold leading-snug text-white">{match.result}</p>
          <div className="mt-2 flex flex-col items-center gap-0.5 text-sm text-white/70">
            {match.innings.map((i, k) => (
              <span key={k}>
                {match.teams[i.batting].name}{" "}
                <b className="text-white">
                  {i.runs}/{i.wickets}
                </b>
              </span>
            ))}
          </div>
        </div>
        <button
          onClick={props.onPlayAgain}
          className="w-full rounded-lg bg-blue-600 px-4 py-3 font-bold text-white transition hover:bg-blue-500"
        >
          Play again
        </button>
      </Panel>
    );
  }

  // In play, bowling: the user shapes each ball.
  if (userBowling) {
    return (
      <BowlingControls
        length={props.bowlLength}
        onPickLength={props.onPickLength}
        lastSwing={props.lastSwing}
        busy={busy}
        onBowl={props.onBowl}
      />
    );
  }

  // In play but neither batting nor bowling (shouldn't normally happen).
  if (!userBatting) {
    return (
      <Panel>
        <p className="text-center text-sm text-white/70">
          {match.teams[currentInnings(match)!.bowling].name} are bowling — watch the{" "}
          {match.teams[currentInnings(match)!.batting].name} innings.
        </p>
      </Panel>
    );
  }

  return <BattingControls busy={busy} onNextBall={props.onNextBall} onShot={props.onShot} />;
}

/** A keyboard key, drawn as a small keycap. */
function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-grid min-w-[1.35rem] place-items-center rounded-md border border-white/25 bg-white/10 px-1 py-px font-mono text-[11px] font-bold leading-none text-white/90 shadow-[inset_0_-1px_0_rgba(255,255,255,0.15)]">
      {children}
    </kbd>
  );
}

function DockTitle({ children, hint }: { children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-[11px] font-bold uppercase tracking-[0.18em] text-amber-300">{children}</span>
      {hint}
    </div>
  );
}

/** A D-pad cell: the key, a label, and a click that does the same as the key. */
function PadButton({
  k,
  label,
  onClick,
  disabled,
  active,
  className = "",
}: {
  k: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`flex flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-semibold transition disabled:opacity-40 ${
        active ? "bg-white text-slate-900" : "bg-white/10 text-white/85 hover:bg-white/20"
      } ${className}`}
    >
      <span className="text-sm leading-none">{k}</span>
      {label}
    </button>
  );
}

function BattingControls({
  busy,
  onNextBall,
  onShot,
}: {
  busy: boolean;
  onNextBall: () => void;
  onShot: (d: Direction) => void;
}) {
  return (
    <Panel>
      <DockTitle hint={<Kbd>Enter</Kbd>}>Batting</DockTitle>
      <button
        onClick={onNextBall}
        disabled={busy}
        className="w-full rounded-lg bg-blue-600 px-3 py-2 text-sm font-bold text-white shadow-lg transition hover:bg-blue-500 disabled:opacity-50"
      >
        {busy ? "Ball in play…" : "Next ball"}
      </button>
      <div className="grid grid-cols-3 gap-1.5">
        <span />
        <PadButton k="↑" label="Straight" onClick={() => onShot("straight")} disabled={!busy} />
        <span />
        <PadButton k="←" label="Leg side" onClick={() => onShot("leg")} disabled={!busy} />
        <span className="grid place-items-center text-lg" aria-hidden>
          🏏
        </span>
        <PadButton k="→" label="Off side" onClick={() => onShot("off")} disabled={!busy} />
      </div>
      <p className="text-center text-[11px] leading-snug text-white/55 max-sm:hidden">
        Play the shot with <Kbd>←</Kbd> <Kbd>↑</Kbd> <Kbd>→</Kbd> as the ball reaches the bat.
      </p>
    </Panel>
  );
}

function BowlingControls({
  length,
  onPickLength,
  lastSwing,
  busy,
  onBowl,
}: {
  length: Length;
  onPickLength: (l: Length) => void;
  lastSwing: Swing | null;
  busy: boolean;
  onBowl: (s: Swing) => void;
}) {
  return (
    <Panel>
      <DockTitle hint={<span className="text-[10px] text-white/50">{busy ? "Ball in play…" : "Your over"}</span>}>
        Bowling
      </DockTitle>

      {/* Length, laid out like the pitch: yorker at the batsman's end, bouncer short. */}
      <div className="flex flex-col gap-1">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-white/45">
          Length <span className="max-sm:hidden"><Kbd>1</Kbd>–<Kbd>5</Kbd></span>
        </span>
        <div className="flex flex-col gap-1 max-sm:grid max-sm:grid-cols-5">
          {LENGTHS.map((l) => (
            <button
              key={l.value}
              onClick={() => onPickLength(l.value)}
              className={`flex items-center gap-2 rounded-md px-2 py-1 text-xs font-semibold transition max-sm:flex-col max-sm:gap-0.5 max-sm:px-1 max-sm:text-[10px] ${
                length === l.value ? l.on : "bg-white/[0.07] text-white/80 hover:bg-white/15"
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${length === l.value ? "bg-black/60" : l.dot}`} />
              <span className="flex-1 text-left max-sm:hidden">{l.label}</span>
              <span className="sm:hidden">{l.short}</span>
              <span className="font-mono text-[10px] opacity-60 max-sm:hidden">{l.key}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Swing: each arrow bowls straight away. */}
      <div className="flex flex-col gap-1">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-white/45">Bowl it</span>
        <div className="grid grid-cols-3 gap-1.5">
          <span />
          <PadButton k="↑" label="Straight" onClick={() => onBowl("straight")} disabled={busy} active={lastSwing === "straight"} />
          <span />
          <PadButton k="←" label="Outswing" onClick={() => onBowl("outswing")} disabled={busy} active={lastSwing === "outswing"} />
          <PadButton k="↓" label="Reverse" onClick={() => onBowl("reverse")} disabled={busy} active={lastSwing === "reverse"} />
          <PadButton k="→" label="Inswing" onClick={() => onBowl("inswing")} disabled={busy} active={lastSwing === "inswing"} />
        </div>
        <PadButton
          k="S"
          label="Slower ball"
          onClick={() => onBowl("slower")}
          disabled={busy}
          active={lastSwing === "slower"}
          className="!flex-row !gap-2 justify-center"
        />
      </div>
      <p className="text-center text-[11px] leading-snug text-white/55 max-sm:hidden">
        Pick a length, then bowl with an arrow. The ring on the pitch shows where it lands.
      </p>
    </Panel>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5 rounded-xl bg-slate-950/80 p-3 shadow-2xl ring-1 ring-white/10 backdrop-blur-md">
      {children}
    </div>
  );
}

// A plain two-faced tossing coin: a flat metal disc stamped H on one side and T
// on the other. It tumbles while the toss is decided, then settles on `face`.
function Coin({ spinning, face }: { spinning: boolean; face?: string }) {
  return (
    <div className="mx-auto [perspective:700px]">
      <div
        className="relative h-20 w-20 [transform-style:preserve-3d] transition-transform duration-300"
        style={
          spinning
            ? { animation: "coinflip 0.5s linear infinite" }
            : { transform: `rotateX(${face === "T" ? 180 : 0}deg)` }
        }
      >
        <CoinFace label="H" />
        <CoinFace label="T" back />
      </div>
    </div>
  );
}

function CoinFace({ label, back }: { label: string; back?: boolean }) {
  return (
    <div
      className="absolute inset-0 grid place-items-center rounded-full bg-gradient-to-b from-amber-200 to-amber-400 text-3xl font-black tracking-tight text-amber-900 ring-4 ring-amber-500/70 shadow-[0_6px_18px_rgba(0,0,0,0.45)] [backface-visibility:hidden]"
      style={back ? { transform: "rotateX(180deg)" } : undefined}
    >
      {label}
    </div>
  );
}

/** The official toss: call the coin, then the winner elects to bat or bowl. */
function TossPanel({
  match,
  busy,
  onToss,
  onElect,
  onStartMatch,
}: {
  match: MatchState;
  busy: boolean;
  onToss: (c: CoinSide) => Promise<unknown> | void;
  onElect: (d: TossChoice) => void;
  onStartMatch: () => void;
}) {
  const [flipping, setFlipping] = useState(false);
  const [called, setCalled] = useState<CoinSide | null>(null);
  const toss = match.toss;
  const user = match.user_team;
  const nameOf = (c: TeamCode) => match.teams[c].name;
  const faceOf = (c: CoinSide) => (c === "heads" ? "H" : "T");

  // Spin the coin until the toss resolves (phase changes) or the call fails.
  const call = (c: CoinSide) => {
    setCalled(c);
    setFlipping(true);
    Promise.resolve(onToss(c)).finally(() => setFlipping(false));
  };

  if (match.phase === "toss") {
    return (
      <Panel>
        <Coin spinning={flipping} face={called ? faceOf(called) : undefined} />
        {flipping ? (
          <p className="text-center text-sm font-medium text-white/80">Flipping the coin…</p>
        ) : (
          <>
            <p className="text-center text-sm text-white/80">Flip the coin — call it in the air.</p>
            <div className="flex gap-3">
              {(["heads", "tails"] as CoinSide[]).map((c) => (
                <button
                  key={c}
                  disabled={busy}
                  onClick={() => call(c)}
                  className="flex-1 rounded-lg bg-white/10 px-4 py-3 font-semibold capitalize text-white transition hover:bg-white/20 disabled:opacity-50"
                >
                  {c}
                </button>
              ))}
            </div>
          </>
        )}
      </Panel>
    );
  }

  if (match.phase === "elect" && toss) {
    return (
      <Panel>
        <Coin spinning={false} face={faceOf(toss.outcome)} />
        <p className="text-center text-sm font-semibold text-amber-300">
          It&apos;s {toss.outcome} — you won the toss! 🎉
        </p>
        <p className="text-center text-xs text-white/60">Will you bat or bowl?</p>
        <div className="flex gap-3">
          <button
            disabled={busy}
            onClick={() => onElect("bat")}
            className="flex-1 rounded-lg bg-amber-500 px-4 py-3 font-bold text-black transition hover:bg-amber-400 disabled:opacity-50"
          >
            🏏 Bat
          </button>
          <button
            disabled={busy}
            onClick={() => onElect("bowl")}
            className="flex-1 rounded-lg bg-blue-600 px-4 py-3 font-bold text-white transition hover:bg-blue-500 disabled:opacity-50"
          >
            ⚾ Bowl
          </button>
        </div>
      </Panel>
    );
  }

  if (match.phase === "toss_result" && toss && toss.batting_first) {
    const youBatFirst = toss.batting_first === user;
    return (
      <Panel>
        <Coin spinning={false} face={faceOf(toss.outcome)} />
        <p className="text-center text-sm font-semibold text-white">
          {nameOf(toss.winner)} won the toss and chose to{" "}
          <span className="text-amber-300">{toss.choice === "bat" ? "bat" : "bowl"}</span>.
        </p>
        <p className="text-center text-xs text-white/60">
          {youBatFirst
            ? "You bat first — go set a target."
            : `${nameOf(toss.batting_first)} bats first — you'll bowl, then chase.`}
        </p>
        <button
          disabled={busy}
          onClick={onStartMatch}
          className="w-full rounded-lg bg-blue-600 px-4 py-3 font-bold text-white shadow-lg transition hover:bg-blue-500 disabled:opacity-50"
        >
          Start match →
        </button>
      </Panel>
    );
  }

  return null;
}

function StartScreen({ onStart, error }: { onStart: (t: TeamCode) => void; error: string | null }) {
  const [view, setView] = useState<"menu" | "team">("menu");
  return (
    <main className="relative mx-auto flex h-[100dvh] w-full max-w-5xl flex-col overflow-hidden">
      {/* Cinematic looping hero behind everything. */}
      <div className="absolute inset-0 -z-10 overflow-hidden">
        <HeroScene className="h-full w-full scale-[1.12] object-cover [object-position:50%_44%]" />
        {/* Scrims: darken top and bottom so the title and buttons read clearly. */}
        <div className="absolute inset-0 bg-gradient-to-b from-[#060b22]/85 via-transparent to-[#060b22]/95" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#060b22] via-transparent to-transparent" />
      </div>

      <div className="flex flex-1 flex-col items-center justify-between px-4 py-6 text-center sm:py-10">
        <div className="animate-[pop_0.5s_ease-out]">
          <div className="mb-2 flex items-center justify-center gap-2 text-[11px] font-semibold uppercase tracking-[0.3em] text-amber-300/90">
            <span className="h-px w-6 bg-amber-300/50" />
            The Arch-Rivals
            <span className="h-px w-6 bg-amber-300/50" />
          </div>
          <h1 className="text-4xl font-black leading-none tracking-tight text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)] sm:text-6xl">
            Indo-Pak{" "}
            <span className="bg-gradient-to-r from-amber-300 via-orange-400 to-amber-500 bg-clip-text text-transparent">
              Cricket Clash
            </span>
          </h1>
          <p className="mt-3 text-sm text-white/70 sm:text-base">
            India vs Pakistan · 5 overs a side · win the toss, choose to bat or bowl
          </p>
        </div>

        {view === "menu" ? (
          <MainMenu onPlay={() => setView("team")} />
        ) : (
          <TeamSelect onStart={onStart} onBack={() => setView("menu")} error={error} />
        )}
      </div>
    </main>
  );
}

function MainMenu({ onPlay }: { onPlay: () => void }) {
  return (
    <div className="flex w-full max-w-sm animate-[pop_0.3s_ease-out] flex-col gap-3">
      <button
        onClick={onPlay}
        className="group relative overflow-hidden rounded-2xl bg-gradient-to-r from-amber-400 to-orange-500 px-6 py-4 text-xl font-black text-black shadow-2xl ring-1 ring-white/30 transition hover:scale-[1.03]"
      >
        <span className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/30 to-transparent" />
        ▶ PLAY
      </button>
      <div className="grid grid-cols-2 gap-3">
        <Link
          href="/achievements"
          className="rounded-xl bg-white/10 px-4 py-3 font-semibold text-white backdrop-blur transition hover:bg-white/20"
        >
          🏅 Achievements
        </Link>
        <Link
          href="/stats"
          className="rounded-xl bg-white/10 px-4 py-3 font-semibold text-white backdrop-blur transition hover:bg-white/20"
        >
          📊 Career Stats
        </Link>
      </div>
    </div>
  );
}

function TeamSelect({
  onStart,
  onBack,
  error,
}: {
  onStart: (t: TeamCode) => void;
  onBack: () => void;
  error: string | null;
}) {
  return (
    <div className="w-full max-w-md animate-[pop_0.3s_ease-out]">
      <p className="mb-3 text-xs font-semibold uppercase tracking-widest text-white/60">Choose your team</p>
      <div className="grid grid-cols-2 gap-3 sm:gap-4">
        {(["IND", "PAK"] as TeamCode[]).map((t) => {
          const s = TEAM_STYLE[t];
          return (
            <button
              key={t}
              onClick={() => onStart(t)}
              className={`group relative flex flex-col items-center gap-3 overflow-hidden rounded-2xl ${s.bg} p-5 text-white shadow-2xl ring-1 ring-white/20 transition hover:scale-[1.04] hover:ring-white/50`}
            >
              <span className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/15 to-transparent" />
              <Flag team={t} className="h-16 w-24 shadow-lg ring-1 ring-black/30 transition group-hover:scale-110" />
              <span className="text-lg font-bold">{t === "IND" ? "India" : "Pakistan"}</span>
            </button>
          );
        })}
      </div>
      <button
        onClick={onBack}
        className="mt-4 inline-block rounded-full bg-white/10 px-5 py-2 text-sm font-medium text-white/80 backdrop-blur transition hover:bg-white/20"
      >
        ← Back
      </button>
      {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
    </div>
  );
}
