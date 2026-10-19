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

const AIMS: { value: Direction; label: string; key: string }[] = [
  { value: "leg", label: "Leg side", key: "←" },
  { value: "straight", label: "Straight", key: "↑" },
  { value: "off", label: "Off side", key: "→" },
];

// Bowling: swing is picked with the arrow keys (← out, → in, ↑ straight, ↓ reverse)
// plus a button for the slower ball.
const SWINGS: { value: Swing; label: string; key: string }[] = [
  { value: "outswing", label: "Outswing", key: "←" },
  { value: "straight", label: "Straight", key: "↑" },
  { value: "inswing", label: "Inswing", key: "→" },
  { value: "reverse", label: "Reverse", key: "↓" },
  { value: "slower", label: "Slower", key: "" },
];
// Lengths, back (bouncer) to front (yorker), coloured to match the pitch marker.
const LENGTHS: { value: Length; label: string; color: string }[] = [
  { value: "bouncer", label: "Bouncer", color: "bg-red-500/80" },
  { value: "short", label: "Short", color: "bg-orange-500/80" },
  { value: "good", label: "Good", color: "bg-green-500/80" },
  { value: "full", label: "Full", color: "bg-sky-500/80" },
  { value: "yorker", label: "Yorker", color: "bg-yellow-400/80" },
];

export default function Page() {
  const [match, setMatch] = useState<MatchState | null>(null);
  const [aim, setAim] = useState<Direction>("straight");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultSeq, setResultSeq] = useState(0);
  const [paused, setPaused] = useState(false);
  const [confirmingSkip, setConfirmingSkip] = useState(false);
  const [bowlSwing, setBowlSwing] = useState<Swing>("straight");
  const [bowlLength, setBowlLength] = useState<Length>("good");

  const stadium = useRef<StadiumHandle>(null);
  const aimRef = useRef<Direction>(aim);
  const matchRef = useRef<MatchState | null>(match);
  const pausedRef = useRef(false);
  const bowlSwingRef = useRef<Swing>(bowlSwing);
  const bowlLengthRef = useRef<Length>(bowlLength);
  useEffect(() => {
    aimRef.current = aim;
  }, [aim]);
  useEffect(() => {
    matchRef.current = match;
  }, [match]);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  useEffect(() => {
    bowlSwingRef.current = bowlSwing;
  }, [bowlSwing]);
  useEffect(() => {
    bowlLengthRef.current = bowlLength;
  }, [bowlLength]);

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

  // Play a single ball: delivery -> swing/wait -> outcome animation -> new score.
  const playBall = useCallback(async () => {
    if (!match || !stadium.current) return;
    setBusy(true);
    try {
      const withBall = await run(() => api.delivery(match.id));
      const timing = await stadium.current.bowl(withBall.pending_delivery!);
      const next = await run(() => api.play(match.id, timing, aimRef.current));
      if (next.last_ball) {
        await stadium.current.showResult(next.last_ball);
        setResultSeq((s) => s + 1);
      }
      setMatch(next);
    } finally {
      setBusy(false);
    }
  }, [match, run]);

  // Bowl a ball with the user's chosen swing + length; the computer bats.
  const bowlBall = useCallback(async () => {
    const m = matchRef.current;
    if (!m || !stadium.current) return;
    setBusy(true);
    try {
      await run(() => api.userDelivery(m.id, bowlSwingRef.current, bowlLengthRef.current));
      const next = await run(() => api.play(m.id, null, "straight"));
      if (next.last_ball) {
        await stadium.current.replay(next.last_ball);
        setResultSeq((s) => s + 1);
      }
      setMatch(next);
    } finally {
      setBusy(false);
    }
  }, [run]);

  // Fast-forward the rest of the opponent's innings to the result (the engine
  // won't skip your own). Open the confirmation first; it runs only on "Yes".
  const requestSkip = useCallback(() => setConfirmingSkip(true), []);

  const skipInnings = useCallback(() => {
    setConfirmingSkip(false);
    const m = matchRef.current;
    const inn = m ? currentInnings(m) : null;
    if (!m || !inn || inn.complete || inn.batting === m.user_team) return;
    setPaused(false);
    setBusy(true);
    run(() => api.simulate(m.id))
      .then((done) => {
        setMatch(done);
        setResultSeq((s) => s + 1);
      })
      .finally(() => setBusy(false));
  }, [run]);

  // Restart: a fresh match with the same team, back to the toss.
  const restart = useCallback(() => {
    const m = matchRef.current;
    if (!m) return;
    setPaused(false);
    setConfirmingSkip(false);
    setError(null);
    setBusy(true);
    run(() => api.createMatch(m.user_team))
      .then((fresh) => {
        setMatch(fresh);
        setResultSeq(0);
      })
      .finally(() => setBusy(false));
  }, [run]);

  // Quit back to the main menu.
  const quit = useCallback(() => {
    setPaused(false);
    setConfirmingSkip(false);
    setMatch(null);
    setError(null);
  }, []);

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

  // Global arrow keys: aim the shot while batting, shape the ball while bowling.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const m = matchRef.current;
      if (!m) return;
      const inn = currentInnings(m);
      const inPlay = m.phase === "innings1" || m.phase === "innings2";
      const bowling = !!inn && !inn.complete && inPlay && inn.batting !== m.user_team;
      if (bowling) {
        if (e.key === "ArrowLeft") setBowlSwing("outswing");
        else if (e.key === "ArrowRight") setBowlSwing("inswing");
        else if (e.key === "ArrowUp") setBowlSwing("straight");
        else if (e.key === "ArrowDown") setBowlSwing("reverse");
      } else {
        if (e.key === "ArrowLeft") setAim("leg");
        else if (e.key === "ArrowRight") setAim("off");
        else if (e.key === "ArrowUp") setAim("straight");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!match) return <StartScreen onStart={(t) => run(() => api.createMatch(t)).then(setMatch)} error={error} />;

  const inn = currentInnings(match);
  const inPlay = match.phase === "innings1" || match.phase === "innings2";
  const opponentBatting = !!inn && !inn.complete && inn.batting !== match.user_team;

  return (
    <main className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[#06091a] text-white">
      {/* The stadium grows to fill everything above the control bar. */}
      <div className="relative min-h-0 flex-1">
        {/* interactive follows whose innings it is (and is off while paused) —
            NOT `busy`, which is true for the whole delivery. */}
        <div className="absolute inset-0">
          <Stadium ref={stadium} match={match} aim={aim} interactive={!!userBatting && !paused} />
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

        {/* Score bug, floating just under the top strip. */}
        {inn && match.phase !== "finished" && (
          <div className="pointer-events-none absolute inset-x-0 top-14 z-10 mx-auto w-full max-w-3xl px-3">
            <Scorecard match={match} innings={inn} />
          </div>
        )}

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

      {/* Solid control bar beneath the stadium. */}
      <div className="z-10 mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2 px-2 pb-2 sm:px-3 sm:pb-3">
        <Controls
          match={match}
          aim={aim}
          setAim={setAim}
          busy={busy}
          userBatting={!!userBatting}
          userBowling={userBowling}
          bowlSwing={bowlSwing}
          setBowlSwing={setBowlSwing}
          bowlLength={bowlLength}
          setBowlLength={setBowlLength}
          onBowl={playBall}
          onBowlBall={bowlBall}
          onToss={(c) => run(() => api.toss(match.id, c)).then(setMatch)}
          onElect={(d) => run(() => api.elect(match.id, d)).then(setMatch)}
          onStartMatch={() => run(() => api.startMatch(match.id)).then(setMatch)}
          onNextInnings={() => run(() => api.nextInnings(match.id)).then(setMatch)}
          onPlayAgain={() => setMatch(null)}
        />
        {error && (
          <p className="rounded-lg bg-red-500/15 px-3 py-2 text-center text-sm text-red-200">{error}</p>
        )}
      </div>
    </main>
  );
}

function Controls(props: {
  match: MatchState;
  aim: Direction;
  setAim: (d: Direction) => void;
  busy: boolean;
  userBatting: boolean;
  userBowling: boolean;
  bowlSwing: Swing;
  setBowlSwing: (s: Swing) => void;
  bowlLength: Length;
  setBowlLength: (l: Length) => void;
  onBowl: () => void;
  onBowlBall: () => void;
  onToss: (c: CoinSide) => Promise<unknown> | void;
  onElect: (d: TossChoice) => void;
  onStartMatch: () => void;
  onNextInnings: () => void;
  onPlayAgain: () => void;
}) {
  const { match, aim, setAim, busy, userBatting, userBowling, onBowl } = props;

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
          <p className="mt-1 text-lg font-bold text-white">{match.result}</p>
          <div className="mt-2 flex justify-center gap-6 text-sm text-white/70">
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
        swing={props.bowlSwing}
        setSwing={props.setBowlSwing}
        length={props.bowlLength}
        setLength={props.setBowlLength}
        busy={busy}
        onBowl={props.onBowlBall}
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

  return (
    <Panel>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex flex-1 gap-2">
          {AIMS.map((a) => (
            <button
              key={a.value}
              onClick={() => setAim(a.value)}
              className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium transition ${
                aim === a.value
                  ? "bg-white text-slate-900"
                  : "bg-white/10 text-white/80 hover:bg-white/20"
              }`}
            >
              <span className="mr-1 opacity-60">{a.key}</span>
              {a.label}
            </button>
          ))}
        </div>
        <button
          onClick={onBowl}
          disabled={busy}
          className="rounded-lg bg-blue-600 px-6 py-3 font-bold text-white shadow-lg transition hover:bg-blue-500 disabled:opacity-50 sm:w-48"
        >
          {busy ? "…" : "Bowl next ball"}
        </button>
      </div>
      <p className="text-center text-xs text-white/50">
        Pick where to hit, press <b>Bowl</b>, then tap <b>SPACE</b> (or the pitch) as the ball
        arrives. Time it right for a boundary.
      </p>
    </Panel>
  );
}

function BowlingControls({
  swing,
  setSwing,
  length,
  setLength,
  busy,
  onBowl,
}: {
  swing: Swing;
  setSwing: (s: Swing) => void;
  length: Length;
  setLength: (l: Length) => void;
  busy: boolean;
  onBowl: () => void;
}) {
  return (
    <Panel>
      <div className="flex flex-col gap-2">
        <div>
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-white/50">Length</p>
          <div className="flex gap-1.5">
            {LENGTHS.map((l) => (
              <button
                key={l.value}
                onClick={() => setLength(l.value)}
                className={`flex-1 rounded-lg px-2 py-2 text-xs font-semibold transition ${
                  length === l.value ? `${l.color} text-black ring-2 ring-white/70` : "bg-white/10 text-white/80 hover:bg-white/20"
                }`}
              >
                {l.label}
              </button>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-white/50">Swing</p>
          <div className="flex gap-1.5">
            {SWINGS.map((s) => (
              <button
                key={s.value}
                onClick={() => setSwing(s.value)}
                className={`flex-1 rounded-lg px-2 py-2 text-xs font-semibold transition ${
                  swing === s.value ? "bg-white text-slate-900" : "bg-white/10 text-white/80 hover:bg-white/20"
                }`}
              >
                {s.key && <span className="mr-1 opacity-60">{s.key}</span>}
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <button
        onClick={onBowl}
        disabled={busy}
        className="w-full rounded-lg bg-green-600 px-6 py-3 font-bold text-white shadow-lg transition hover:bg-green-500 disabled:opacity-50"
      >
        {busy ? "…" : "Bowl ⚾"}
      </button>
      <p className="text-center text-xs text-white/50">
        Pick a <b>length</b> and <b>swing</b> (arrow keys: ← out, → in, ↑ straight, ↓ reverse), then{" "}
        <b>Bowl</b>. The coloured ring shows where it will pitch.
      </p>
    </Panel>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-slate-900/90 p-4 ring-1 ring-white/10">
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
