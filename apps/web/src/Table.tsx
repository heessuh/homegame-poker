import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { VARIANTS, tkoPoints } from "@homegame/engine";
import type { SeatView, TableView, WinnerView } from "@homegame/engine";
import { CardBack } from "./CardView";
import { CardFace } from "./CardView";
import { STUD_STREETS, fmt, gameLabel, isStud, liveHandLabel, rabbitCards, showdownInfo, totalPot } from "./util";
import type { ShownHand } from "./util";
import { useNow } from "./ui";
import { ChipStack } from "./Chips";
import { useTableMotion } from "./motion";
import type { Send } from "./App";
import { nameOf } from "./Award";

interface Props {
  view: TableView;
  onSit: (seat: number) => void;
  onMe: () => void;
  send: Send;
}

/** True on screens 700px and wider, where seats sit further out so the bigger board has room. */
function useWide(): boolean {
  const q = "(min-width: 700px)";
  const [wide, setWide] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(q).matches);
  useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return;
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

export function Table({ view, onSit, onMe, send }: Props) {
  const { config, hand, you } = view;
  const n = config.maxSeats;
  const anchor = you.seat ?? 0;
  // The clock counts down from the moment this view arrived, using the time left the server reported. It never
  // compares the server's clock with this device's clock, so a device with a wrong clock still shows the right time.
  const recvAt = useMemo(() => Date.now(), [view]);
  const leftAtRecv = !hand || hand.toActSeat === null ? null
    : hand.actionLeftMs !== undefined ? hand.actionLeftMs
    : hand.actionDeadline !== null ? hand.actionDeadline - recvAt : null;
  const clockFrozen = !!hand && hand.actionDeadline === null && leftAtRecv !== null;
  const now = useNow(leftAtRecv !== null && !clockFrozen);
  const leftMs = leftAtRecv === null ? null : clockFrozen ? leftAtRecv : Math.max(0, leftAtRecv - Math.max(0, now - recvAt));
  const paused = view.status === "paused";
  const stud = isStud(config);
  const points = VARIANTS[config.variant]?.scoring === "points";
  const seatedCount = view.seats.filter(Boolean).length;
  const waitingTitle = view.status === "playing" ? (view.tournament?.level.isBreak ? "Break: play resumes soon" : view.waitingForDeal ? "Waiting for the host to deal" : "Next hand starting…") : seatedCount < 2
    ? `${seatedCount} of 2 seated · ${view.you.seat === null ? "take a seat" : view.you.isHost ? "invite a friend" : "waiting for a player"}`
    : view.you.isHost ? "Host: press Start game" : "Waiting for the host to start";
  const board = hand?.board ?? [];
  // Rabbit hunt: once the hand has ended early, show the cards that would have come (dimmed, in the empty board slots).
  const rabbit = hand && view.lastHand && view.lastHand.handNumber === hand.handNumber ? rabbitCards(view.lastHand) : [];
  const wrapRef = useRef<HTMLDivElement>(null);
  const winnersByPlayer = new Map<string, WinnerView[]>();
  // Winners about to be paid: the final result if the server sent one, else the suggested split of the pending award.
  const pa = view.pendingAward;
  const shownWinners: WinnerView[] = hand?.winners ?? (pa
    ? pa.suggested.map((x) => ({ playerId: x.playerId, amount: x.amount, potIndex: 0, half: "whole" as const, handName: null }))
    : []);
  for (const w of shownWinners) {
    winnersByPlayer.set(w.playerId, [...(winnersByPlayer.get(w.playerId) ?? []), w]);
  }
  const winAmts = new Map<string, number>();
  for (const w of shownWinners) winAmts.set(w.playerId, (winAmts.get(w.playerId) ?? 0) + w.amount);
  const winKey = shownWinners.length
    ? `${hand?.handNumber ?? pa?.handNumber}:${shownWinners.map((w) => `${w.playerId}=${w.amount}`).join(",")}`
    : "";
  // Showdown: a rank under every shown hand; the cards that made each winning hand rise and the rest fade.
  const sd = showdownInfo(view, shownWinners);
  const pot = totalPot(view);
  const pots = hand?.pots ?? [];
  // Each seat's win or loss for the session (cash games). Taken from the ledger between hands, so it doesn't
  // jump around while chips sit in the pot.
  const nets = useRef(new Map<string, number>());
  if ((!hand || hand.winners) && !pa) nets.current = new Map(view.ledger.map((e) => [e.playerId, e.net]));
  const netOf = (id: string): number | null => {
    if (config.mode !== "cash") return null;
    return nets.current.get(id) ?? view.ledger.find((e) => e.playerId === id)?.net ?? null;
  };

  let studStatus: string | null = null;
  if (stud && hand) {
    if (hand.stage === "exchange" && hand.toActSeat !== null) {
      const a = view.seats[hand.toActSeat];
      studStatus = a ? (a.playerId === you.playerId ? "You are exchanging…" : `${a.name} is exchanging…`) : null;
    } else if (hand.stage === "declare" || hand.phase === "declare") {
      const live = view.seats.filter((x): x is SeatView => !!x && x.inHand && !x.folded);
      const done = live.filter((x) => x.hasDeclared || x.declared !== null).length;
      studStatus = hand.winners ? null : `Declaring… ${done}/${live.length}`;
    }
  }

  const wide = useWide();
  // The oval (rail included), as % of the table box. Every seat box and its cards sit OUTSIDE it, touching the rail,
  // so nothing a player shows can cover a bet or the board. Bets sit inside the felt, near each seat.
  const { f: F, w: tableW } = useFeltFit(wrapRef, wide);
  // A narrow table (phones, or a laptop with the side column open) pins bets to the players' boxes.
  const pinBets = !wide || (tableW > 0 && tableW < 760);
  const cx = (F.l + 100 - F.r) / 2, cy = (F.t + 100 - F.b) / 2;
  const rx = (100 - F.l - F.r) / 2, ry = (100 - F.t - F.b) / 2;
  const dir = (seat: number) => {
    const rel = (seat - anchor + n) % n;
    const theta = Math.PI / 2 + (rel * 2 * Math.PI) / n;
    return { c: Math.cos(theta), s: Math.sin(theta) };
  };
  const seatStyle = (seat: number): React.CSSProperties => {
    const { c, s } = dir(seat);
    // Corner seats are pushed fully past the rail in both directions, so the box's inner corner only touches it.
    const push = (v: number) => Math.sign(v) * Math.min(1, Math.abs(v) * 2);
    return {
      left: `calc(${cx + rx * c}% + ${12 * c}px)`, top: `calc(${cy + ry * s}% + ${12 * s}px)`,
      ["--ox" as string]: push(c).toFixed(3), ["--oy" as string]: push(s).toFixed(3),
    };
  };
  // Phones: each bet is pinned to its player's box, on the side facing the table, so it can't land on the pot or board.
  const seatBetStyle = (seat: number): React.CSSProperties => {
    const { c, s } = dir(seat);
    if (Math.abs(s) >= Math.abs(c)) {
      return s < 0 ? { top: "100%", left: "50%", transform: "translate(-50%, 2px)" } : { bottom: "100%", left: "50%", transform: "translate(-50%, -2px)" };
    }
    return c < 0 ? { left: "100%", top: "50%", transform: "translate(3px, -50%)" } : { right: "100%", top: "50%", transform: "translate(-3px, -50%)" };
  };
  const betAt = (seat: number) => {
    const { c, s } = dir(seat);
    const k = pinBets ? 0.95 : 0.88; // phones: bets sit on the rail by each player, clear of the pot and board
    return { x: cx + rx * c * k, y: cy + ry * s * k };
  };

  useTableMotion(wrapRef, view, betAt, winKey, winAmts);

  return (
    <div className="table-wrap" ref={wrapRef}>
      <div className="felt" style={{ left: `${F.l}%`, right: `${F.r}%`, top: `${F.t}%`, bottom: `${F.b}%` }}>
        <div className="felt-inner" />
      </div>

      <div className="center" style={{ top: `${cy + (wide ? 0 : 3)}%`, width: `${rx * 2 * 0.86}%` }}>
        {hand ? (
          <>
            <div className="pot" data-pot>
              {pot > 0 && <ChipStack amount={pot} bb={config.bigBlind} />}
              <span className="potlabel">Pot <b>{fmt(pot)}</b></span>
              {pots.length > 1 && (
                <span className="pots">
                  {pots.map((p, i) => (
                    <span key={i} className="potchip">{i === 0 ? "Main" : `Side ${i}`} {fmt(p.amount)}</span>
                  ))}
                </span>
              )}
            </div>
            {!stud && (
              <div className="board">
                {Array.from({ length: 5 }, (_, i) => {
                  const c = hand.board[i];
                  if (c) return <CardFace key={i} card={c} size="md" className={sd ? (sd.board.has(c) ? "used" : "unused") : ""} />;
                  const rc = rabbit[i - hand.board.length];
                  return rc ? <CardFace key={i} card={rc} size="md" className="rabbit" /> : <div key={i} className="card slot md" />;
                })}
              </div>
            )}
            {!stud && rabbit.length > 0 && <div className="rabbitlabel muted small">Would have come</div>}
            {stud && studStatus && <div className="studstatus">{studStatus}</div>}
            <div className="phase">Hand #{hand.handNumber} · {hand.winners && view.status === "playing" && view.nextHandInMs != null
              ? <NextHandIn view={view} />
              : hand.winners && view.waitingForDeal ? <span className="nexthand">waiting for the host to deal</span>
              : stud ? (STUD_STREETS[hand.phase] ?? hand.phase) : hand.phase}</div>
            {paused && !hand.winners && <div className="pausedbadge" role="status">Paused{view.you.isHost ? " · press Resume to continue" : " by the host"}</div>}
            {hand.winners && !pa && <WinBanner view={view} winners={hand.winners} />}
            {pa && <AwardAnnounce view={view} winners={shownWinners} />}
          </>
        ) : (
          <div className="waiting">
            <div className="big">{view.status === "paused" ? "Paused" : waitingTitle}</div>
            <div className="muted">
              {VARIANTS[config.variant] ? gameLabel(VARIANTS[config.variant], config) : config.variant} ·{" "}
              {isStud(config)
                ? `Ante ${fmt(config.stud.ante)} · bets up to ${fmt(config.stud.maxBet)}, last round ${fmt(config.stud.maxBetLastRound)}`
                : `${fmt(config.smallBlind)}/${fmt(config.bigBlind)}`}
            </div>
            {pa && <AwardAnnounce view={view} winners={shownWinners} />}
          </div>
        )}
      </div>

      {view.seats.map((s, i) => {
        const style = seatStyle(i);
        if (!s) {
          return (
            <div key={i} className="seat empty" style={style} data-seat={i}>
              {you.seat === null ? (
                <button className="sitbtn" onClick={() => onSit(i)}>Sit here</button>
              ) : (
                <span className="openseat">Open</span>
              )}
            </div>
          );
        }
        const isMe = s.playerId === you.playerId;
        const bp = betAt(i);
        return (
          <SeatBlock
            key={i}
            idx={i}
            bb={config.bigBlind}
            s={s}
            isMe={isMe}
            style={style}
            toAct={hand?.toActSeat === i}
            leftMs={hand?.toActSeat === i ? leftMs : null}
            frozen={clockFrozen}
            timeoutSec={s.timeLimitSec ?? config.actionTimeoutSec}
            onMe={onMe}
            stud={stud}
            points={points}
            board={board}
            wins={winnersByPlayer.get(s.playerId)}
            showdownDim={shownWinners.length > 0 && !winnersByPlayer.has(s.playerId)}
            shown={sd?.seats.get(s.playerId)}
            myHand={isMe && s.inHand && !s.folded ? liveHandLabel(config.variant, s.holeCards, board) : null}
            net={netOf(s.playerId)}
            betPos={bp}
            seatBet={pinBets ? seatBetStyle(i) : null}
          />
        );
      })}
    </div>
  );
}

type Insets = { l: number; r: number; t: number; b: number };

/**
 * How far in from each edge of the table box the oval sits (in %), so every seat box fits outside it. It measures the
 * seat boxes as this browser actually drew them (fonts differ between Chrome, Edge, Firefox and Safari), and only
 * makes room, never takes it back, until the table changes size: the oval doesn't jitter as labels come and go.
 */
function useFeltFit(wrapRef: React.RefObject<HTMLDivElement | null>, wide: boolean): { f: Insets; w: number } {
  const base: Insets = wide ? { l: 15, r: 15, t: 22, b: 27 } : { l: 21, r: 21, t: 20, b: 29 };
  const [fit, setFit] = useState<{ key: string; f: Insets; w: number } | null>(null);
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !H) return;
    const key = `${W}x${H}`;
    const need: Insets = { l: 0, r: 0, t: 0, b: 0 };
    wrap.querySelectorAll<HTMLElement>(".seat").forEach((el) => {
      const ox = parseFloat(el.style.getPropertyValue("--ox")) || 0;
      const oy = parseFloat(el.style.getPropertyValue("--oy")) || 0;
      // Only the parts every seat always has (cards and name box); short-lived labels may brush the rail.
      let top = Infinity, bot = -Infinity;
      el.querySelectorAll<HTMLElement>(":scope > .cardrow, :scope > .studcards, :scope > .pod, :scope > .plate").forEach((c) => {
        top = Math.min(top, c.offsetTop);
        bot = Math.max(bot, c.offsetTop + c.offsetHeight);
      });
      const w = el.offsetWidth + 16, h = (bot > top ? bot - top : el.offsetHeight) + 16;
      if (oy <= -0.99) need.t = Math.max(need.t, h);
      if (oy >= 0.99) need.b = Math.max(need.b, h);
      if (ox <= -0.99) need.l = Math.max(need.l, w);
      if (ox >= 0.99) need.r = Math.max(need.r, w);
    });
    const pct = (px: number, of: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, (px / of) * 100));
    const measured: Insets = {
      l: pct(need.l, W, 8, 30), r: pct(need.r, W, 8, 30),
      t: pct(need.t, H, 10, wide ? 30 : 26), b: pct(need.b, H, 12, wide ? 34 : 30),
    };
    // Grow only (per table size), so the oval keeps its shape for the session.
    const prev = fit && fit.key === key ? fit.f : null;
    const next: Insets = prev
      ? { l: Math.max(prev.l, measured.l), r: Math.max(prev.r, measured.r), t: Math.max(prev.t, measured.t), b: Math.max(prev.b, measured.b) }
      : measured;
    // Keep the oval left and right halves even, so the table looks balanced.
    next.l = next.r = Math.max(next.l, next.r);
    if (!prev || Math.abs(prev.l - next.l) + Math.abs(prev.t - next.t) + Math.abs(prev.b - next.b) > 0.3) setFit({ key, f: next, w: W });
  });
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setFit((f) => (f && f.key !== `${wrap.clientWidth}x${wrap.clientHeight}` ? null : f)));
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [wrapRef]);
  return { f: fit?.f ?? base, w: fit?.w ?? 0 };
}

function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] ?? "?") + (w.length > 1 ? w[w.length - 1][0] : "")).toUpperCase();
}
function hue(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

function SeatBlock(props: {
  idx: number; bb: number;
  s: SeatView; isMe: boolean; style: React.CSSProperties; toAct: boolean; leftMs: number | null; frozen: boolean;
  timeoutSec: number; stud: boolean; points: boolean; board: string[]; wins?: WinnerView[]; showdownDim: boolean; shown?: ShownHand;
  myHand: string | null; net: number | null;
  betPos: { x: number; y: number }; seatBet: React.CSSProperties | null; onMe: () => void;
}) {
  const { s, isMe, toAct, wins } = props;
  const size = isMe ? "lg" : "sm";
  const frac = toAct && props.leftMs !== null && props.timeoutSec > 0
    ? Math.max(0, Math.min(1, props.leftMs / (props.timeoutSec * 1000)))
    : null;
  // Always whole seconds; a minute or more shows as m:ss.
  const secs = toAct && props.leftMs !== null ? Math.max(0, Math.ceil(props.leftMs / 1000)) : null;
  const secsText = secs === null ? "" : secs >= 60 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : `${secs}s`;
  // The winning hand's rank, shown on the winner's cards. High and low halves each get their own badge.
  const ranks = wins ? [...new Map(wins.filter((w) => w.handName).map((w) => [w.half + "|" + w.handName, w])).values()] : [];
  const winTotal = wins?.reduce((a, w) => a + w.amount, 0) ?? 0;
  const cls = ["seat", isMe ? "me" : "", toAct ? "toact" : "", s.folded ? "folded" : "", s.sittingOut ? "out" : "",
    !s.connected ? "offline" : "", wins ? "winner" : "", props.showdownDim && !wins ? "loser" : ""].filter(Boolean).join(" ");

  const hasHole = !!s.holeCards && s.holeCards.length > 0;
  const live = s.inHand && !s.folded;
  // Board games fan the hole cards slightly, like a hand held at the table.
  const holeN = hasHole ? s.holeCards!.length : live ? s.holeCount : 0;
  const fan = (i: number): React.CSSProperties | undefined => {
    if (props.stud || holeN < 2) return undefined;
    const step = holeN === 2 ? 7 : holeN === 3 ? 6 : holeN === 4 ? 5 : 4;
    return { ["--rot" as string]: `${(i - (holeN - 1) / 2) * step}deg` };
  };
  const used = props.shown?.used ?? null;
  const holeNodes: React.ReactNode[] = hasHole
    ? s.holeCards!.map((c, i) => <CardFace key={"h" + i + c} card={c} size={size} style={fan(i)} className={[props.stud && isMe ? "mark-down" : "", props.points && props.board.some((b) => b[0] === c[0]) ? "cancelled" : "", used ? (used.has(c) ? "used" : "unused") : ""].filter(Boolean).join(" ")} />)
    : live ? Array.from({ length: s.holeCount }, (_, i) => <CardBack key={"b" + i} size={size} style={fan(i)} />) : [];
  const upNodes = props.stud && !s.folded
    ? s.upCards.map((c, i) => <CardFace key={"u" + i + c} card={c} size={size} className={isMe ? "mark-up" : "up"} />)
    : [];
  let cards: React.ReactNode = null;
  if (props.stud && (holeNodes.length > 0 || upNodes.length > 0)) {
    cards = (
      <div className="studcards">
        {holeNodes.length > 0 && <div className="cardrow hole grp" data-n={holeNodes.length}>{holeNodes}{isMe && <span className="cap">down</span>}</div>}
        {upNodes.length > 0 && <div className="cardrow hole up grp" data-n={upNodes.length}>{upNodes}{isMe && <span className="cap">up</span>}</div>}
      </div>
    );
  } else if (holeNodes.length > 0) {
    cards = <div className="cardrow hole fan" data-n={holeNodes.length}>{holeNodes}</div>;
  }
  const declBadge = s.declared ? s.declared.toUpperCase() : null;
  const av = s.avatar;
  const isNum = !!av && /^\d+$/.test(av);
  const avStyle: React.CSSProperties = av && !isNum
    ? {}
    : { background: `radial-gradient(circle at 35% 28%, hsl(${hue(s.name)} 38% 42%), hsl(${hue(s.name)} 40% 22%))` };
  const R = 24;
  const C = 2 * Math.PI * R;
  const low = secs !== null && secs <= 5 && !props.frozen;

  return (
    <>
      <div className={cls} style={props.style} data-seat={props.idx}>
        {cards}
        {ranks.length > 0 ? (
          <div className="ranks">
            {ranks.map((w) => <span key={w.half + w.handName} className={`rank ${w.half}`}>{w.half === "low" ? "Low: " : w.half === "high" ? "High: " : ""}{w.handName}</span>)}
          </div>
        ) : props.shown && props.shown.labels.length > 0 ? (
          <div className="ranks">
            {props.shown.labels.map((l) => <span key={l} className="rank lose">{l}</span>)}
          </div>
        ) : props.myHand ? (
          <div className="ranks">
            <span className="rank mine" aria-label={`Your hand: ${props.myHand}`}>{props.myHand}</span>
          </div>
        ) : null}
        <div className="pod">
        <div className="avwrap">
          {frac !== null && (
            <svg className={`ring ${low ? "low" : ""}`} viewBox="0 0 56 56" role="progressbar" aria-valuenow={secs ?? 0} aria-label="Time to act">
              <circle className="ring-track" cx="28" cy="28" r={R} />
              <circle className="ring-fill" cx="28" cy="28" r={R} strokeDasharray={`${C * frac} ${C}`} transform="rotate(-90 28 28)" />
            </svg>
          )}
          <div className={`avatar-circle ${av && !isNum ? "emoji" : ""}`} style={avStyle} aria-hidden="true">
            {av ? av : initials(s.name)}
          </div>
          {s.isButton && <span className="dealer" title="Dealer">D</span>}
          {!s.connected && <span className="offdot" role="img" aria-label="Offline" title="Offline" />}
          {secs !== null && <div className={`secs ${low ? "low" : ""} ${props.frozen ? "frozen" : ""}`}>{props.frozen ? "⏸ " : ""}{secsText}</div>}
        </div>
        <div className={`plate ${isMe ? "clickable" : ""}`} onClick={isMe ? props.onMe : undefined} title={isMe ? "Change avatar" : undefined}>
          <div className="name">{s.name}{isMe ? " (you)" : ""}</div>
          <div className="stack">{fmt(s.stack)}</div>
          {props.net !== null && props.net !== 0 && (
            <div className={`net ${props.net > 0 ? "up" : "down"}`} title="Win or loss this session">
              {props.net > 0 ? "+" : "−"}{fmt(Math.abs(props.net))}
            </div>
          )}
        </div>
        </div>
        <div className="tags">
          {declBadge && <span className="tag decl">{declBadge}</span>}
          {!declBadge && s.hasDeclared && <span className="tag decl ok" aria-label="Declared">✓</span>}
          {props.points && hasHole && !s.folded && (() => {
            const r = tkoPoints(s.holeCards!, props.board as never[]);
            return <span className="tag pts">{r.remaining.length === 0 ? "No cards left" : r.high === r.low ? `${r.high} pts` : `${r.low}–${r.high} pts`}</span>;
          })()}
          {s.allIn && <span className="tag allin">All-in</span>}
          {s.folded && <span className="tag fold">Fold</span>}
          {s.sittingOut && <span className="tag">Away</span>}
          {s.waitingForBlind && <span className="tag">Waits for BB</span>}
          {s.timeLimitSec !== null && <span className="tag timelim">⏱ {s.timeLimitSec === 0 ? "off" : `${s.timeLimitSec}s`}</span>}
        </div>
        {wins ? (
          <div className="seat-note win">
            +{fmt(winTotal)}{wins.some((w) => w.half !== "whole") ? ` ${wins.map((w) => (w.half === "high" ? "High" : w.half === "low" ? "Low" : "")).filter(Boolean).join("+")}` : ""}
          </div>
        ) : s.lastAction && !(s.folded && /^fold/i.test(s.lastAction)) ? (
          <div className="seat-note">{s.lastAction}</div>
        ) : null}
        {wins && <span key={winTotal} className="floatwin" aria-hidden="true">+{fmt(winTotal)}</span>}
        {props.seatBet && s.bet > 0 && (
          <div className="seatbet" data-bet={props.idx} style={props.seatBet}><span className="betamt">{fmt(s.bet)}</span></div>
        )}
      </div>
      {s.bet > 0 && !props.seatBet && (
        <div className="bet" data-bet={props.idx} style={{ left: `${props.betPos.x}%`, top: `${props.betPos.y}%` }}>
          <ChipStack amount={s.bet} bb={props.bb} small />
          <span className="betamt">{fmt(s.bet)}</span>
        </div>
      )}
    </>
  );
}

/** Who won, how much, and with which hand: shown in the middle of the table when a hand ends. */
/** The break between hands: counts down to the next deal (the host can change the game meanwhile). */
function NextHandIn({ view }: { view: TableView }) {
  // Counts down from when this view arrived; never compares device and server clocks.
  const recvAt = useMemo(() => Date.now(), [view]);
  const now = useNow(true);
  const secs = Math.max(0, Math.ceil(((view.nextHandInMs ?? 0) - Math.max(0, now - recvAt)) / 1000));
  return <span className="nexthand">{secs > 0 ? `next hand in ${secs}s` : "dealing…"}</span>;
}

function WinBanner({ view, winners }: { view: TableView; winners: WinnerView[] }) {
  const groups = new Map<string, { id: string; amount: number; half: WinnerView["half"]; hand: string | null }>();
  for (const w of winners) {
    const key = `${w.playerId}|${w.half}|${w.handName ?? ""}`;
    const g = groups.get(key) ?? { id: w.playerId, amount: 0, half: w.half, hand: w.handName };
    g.amount += w.amount;
    groups.set(key, g);
  }
  return (
    <div className="winbanner" role="status">
      {[...groups.values()].map((g, i) => (
        <div key={i}>
          <b>{nameOf(view, g.id)}</b> wins {fmt(g.amount)}{g.half === "high" ? " (High)" : g.half === "low" ? " (Low)" : ""}
          {g.hand ? <> with <b>{g.hand}</b></> : null}
        </div>
      ))}
    </div>
  );
}

/** Shown to EVERY player while the dealer finalizes the payout. */
function AwardAnnounce({ view, winners }: { view: TableView; winners: WinnerView[] }) {
  const pa = view.pendingAward!;
  const rows = winners.map((w) => {
    const half = w.half === "high" ? " (High)" : w.half === "low" ? " (Low)" : "";
    return `${nameOf(view, w.playerId)} ${fmt(w.amount)}${half}${w.handName ? ` · ${w.handName}` : ""}`;
  });
  return (
    <div className="await" role="status">
      <div>{view.you.isHost ? "Confirm the award below" : "The dealer is confirming the award"} · {fmt(pa.amount)}</div>
      {rows.length > 0 && <div className="awardlist">{rows.map((r, i) => <div key={i}>{r}</div>)}</div>}
    </div>
  );
}
