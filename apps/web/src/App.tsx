import { useDealerWatch } from "./DealerLog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io } from "socket.io-client";
import type { Socket } from "socket.io-client";
import { DEFAULT_CONFIG, VARIANTS } from "@homegame/engine";
import type { VariantId } from "@homegame/engine";
import type { ClientToServerEvents, ServerToClientEvents, TableView } from "@homegame/engine";
import { Table } from "./Table";
import { ActionBar } from "./ActionBar";
import { PreActions } from "./PreActions";
import { useSoundOn, useTableSounds } from "./sound";
import { SidePanel } from "./SidePanel";
import type { Tab } from "./SidePanel";
import { FIXTURE_LABELS, makeFixtures } from "./mock";
import type { FixtureId } from "./mock";
import { AwardPanel } from "./Award";
import { TournamentHud } from "./Tournament";
import { Avatar, AvatarPicker, Modal, MoneyInput, Wordmark, loadAvatar, saveAvatar } from "./ui";
import { newClientSeed, rememberSeed } from "./fairness";
import { FairWatch } from "./FairBanner";
import { BuildInfo } from "./BuildInfo";
import { fmt, gameLabel, isStud, rulesLines, getPlayerToken, setMoneyMode, randomId, storeGet, storeSet } from "./util";

export type Send = <E extends keyof ClientToServerEvents>(ev: E, ...args: Parameters<ClientToServerEvents[E]>) => void;

const MOCK = new URLSearchParams(location.search).has("mock");

function useHash(): string {
  const [h, setH] = useState(() => decodeURIComponent(location.hash.slice(1)));
  useEffect(() => {
    const on = () => setH(decodeURIComponent(location.hash.slice(1)));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return h;
}

export function App() {
  const tableId = useHash();
  const [name, setName] = useState(() => storeGet("hg.name") ?? "");
  // The name is asked once per table (pre-filled with the last one used), so a new table never joins under an old name
  // without asking. Reloading or reconnecting to a table already joined in this browser goes straight back in.
  const [joinedId, setJoinedId] = useState<string | null>(null);
  const joined = !!tableId && (joinedId === tableId || storeGet("hg.joined." + tableId) === "1");
  const [avatar, setAvatar] = useState<string | null>(() => loadAvatar());
  const changeAvatar = useCallback((a: string | null) => { saveAvatar(a); setAvatar(a); }, []);
  const changeName = useCallback((n: string) => { storeSet("hg.name", n); setName(n); }, []);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number>();

  const showToast = useCallback((m: string) => {
    setToast(m);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), m.length > 60 ? 12000 : 4500);
  }, []);

  let body: React.ReactNode;
  if (MOCK) body = <MockRoom showToast={showToast} avatar={avatar} onAvatar={changeAvatar} />;
  else if (!tableId) body = <Landing />;
  else if (!joined || !name.trim()) {
    body = (
      <JoinForm
        tableId={tableId}
        initial={name}
        avatar={avatar}
        onAvatar={changeAvatar}
        onJoin={(n) => { storeSet("hg.name", n); storeSet("hg.joined." + tableId, "1"); setName(n); setJoinedId(tableId); }}
      />
    );
  } else body = <LiveRoom tableId={tableId} name={name.trim()} onName={changeName} avatar={avatar} onAvatar={changeAvatar} showToast={showToast} />;

  return (
    <>
      {body}
      {toast && <div className="toast" role="alert" onClick={() => setToast(null)}>{toast}</div>}
    </>
  );
}

function Landing() {
  const [code, setCode] = useState("");
  const create = () => { location.hash = randomId(12); };
  const join = () => { const c = code.trim().replace(/^.*#/, ""); if (c) location.hash = c; };
  return (
    <main className="landing">
      <h1><Wordmark size="lg" /></h1>
      <p className="muted">A private table for friends. Hold’em, Omaha and more, cash games or tournaments. No accounts.</p>
      <button className="btn call big" onClick={create}>Create a table</button>
      <div className="or">or</div>
      <form className="joinrow" onSubmit={(e) => { e.preventDefault(); join(); }}>
        <label className="sr" htmlFor="table-code">Table code</label>
        <input id="table-code" placeholder="Table code" value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="off" />
        <button className="btn" type="submit" disabled={!code.trim()}>Join table</button>
      </form>
      <BuildInfo />
    </main>
  );
}

function JoinForm({ tableId, initial, avatar, onAvatar, onJoin }: { tableId: string; initial: string; avatar: string | null; onAvatar: (a: string | null) => void; onJoin: (n: string) => void }) {
  const [n, setN] = useState(initial);
  const [picking, setPicking] = useState(false);
  return (
    <main className="landing">
      <h1>Join table <code>{tableId}</code></h1>
      <form className="joinrow" onSubmit={(e) => { e.preventDefault(); if (n.trim()) onJoin(n.trim()); }}>
        <label className="sr" htmlFor="player-name">Your name</label>
        <input id="player-name" placeholder="Your name" value={n} maxLength={20} autoFocus onChange={(e) => setN(e.target.value)} />
        <button className="btn call" type="submit" disabled={!n.trim()}>Join</button>
      </form>
      <button type="button" className="btn avbtn" onClick={() => setPicking(true)}>
        {avatar ? <><Avatar a={avatar} /> Change avatar</> : "Pick an avatar (optional)"}
      </button>
      {picking && <AvatarPicker current={avatar} onPick={onAvatar} onClose={() => setPicking(false)} />}
      <a href="#" className="muted" onClick={(e) => { e.preventDefault(); location.hash = ""; }}>Back</a>
    </main>
  );
}

function LiveRoom({ tableId, name, onName, avatar, onAvatar, showToast }: { tableId: string; name: string; onName: (n: string) => void; avatar: string | null; onAvatar: (a: string | null) => void; showToast: (m: string) => void }) {
  const avatarRef = useRef(avatar);
  avatarRef.current = avatar;
  // A ref, so changing the name at the table doesn't reconnect the socket, and a later reconnect joins under the new name.
  const nameRef = useRef(name);
  nameRef.current = name;
  const [view, setView] = useState<TableView | null>(null);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<Socket<ServerToClientEvents, ClientToServerEvents> | null>(null);

  useEffect(() => {
    const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io();
    socketRef.current = socket;
    const token = getPlayerToken();
    const doJoin = () => { setConnected(true); socket.emit("join", { tableId, name: nameRef.current, playerToken: token, avatar: avatarRef.current }); };
    socket.on("connect", doJoin);
    socket.on("disconnect", () => setConnected(false));
    socket.on("state", setView);
    socket.on("error", (p) => showToast(p.message));
    return () => { socket.disconnect(); socketRef.current = null; };
  }, [tableId, showToast]);

  const send = useMemo<Send>(() => (ev, ...args) => {
    (socketRef.current?.emit as unknown as (e: string, ...a: unknown[]) => void)?.(ev, ...args);
  }, []);

  // Provably fair shuffle: every new server-seed commitment is answered once with a fresh random client seed.
  const fairSeen = useRef<string | null>(null);
  const fair = view?.fairness ?? null;
  useEffect(() => {
    if (!fair) return;
    const key = `${tableId}|${fair.nextHandNumber}|${fair.serverSeedHash}`;
    if (fairSeen.current === key) return;
    fairSeen.current = key;
    const clientSeed = newClientSeed();
    rememberSeed({ tableId: view!.tableId, handNumber: fair.nextHandNumber, serverSeedHash: fair.serverSeedHash, clientSeed });
    send("seed", { handNumber: fair.nextHandNumber, clientSeed });
  }, [fair?.nextHandNumber, fair?.serverSeedHash, send, tableId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!view) return <main className="landing"><p className="muted">{connected ? "Joining table…" : "Connecting…"}</p></main>;
  return <><FairWatch view={view} /><Room view={view} send={send} connected={connected} avatar={avatar} onAvatar={onAvatar} onName={onName} /></>;
}

function MockRoom({ showToast, avatar, onAvatar }: { showToast: (m: string) => void; avatar: string | null; onAvatar: (a: string | null) => void }) {
  const [fixtures, setFixtures] = useState<Record<FixtureId, TableView> | null>(null);
  const [id, setId] = useState<FixtureId>("plo5-turn");
  const fixturesRef = useRef<Record<FixtureId, TableView> | null>(null);
  const idRef = useRef<FixtureId>(id);
  idRef.current = id;
  fixturesRef.current = fixtures;
  useEffect(() => { void makeFixtures().then(setFixtures); }, []);
  const send = useMemo<Send>(() => (ev, ...args) => {
    // Mock acks so History and the full log work without a server.
    if (ev === "getHand") {
      const f = fixturesRef.current?.[idRef.current];
      const num = (args[0] as { handNumber: number }).handNumber;
      const base = f?.lastHand ?? null;
      (args[1] as (r: unknown) => void)(base ? { ...base, handNumber: num } : null);
      return;
    }
    if (ev === "getDealerLog") {
      (args[0] as (l: unknown[]) => void)([]);
      return;
    }
    if (ev === "getSessionReview") {
      const q = args[0] as { filter: "all" | "folded-best" | "won-without-best" };
      (args[1] as (r: unknown) => void)({ filter: q.filter, page: 0, pageSize: 10, total: 0, totalHands: 0, hands: [] });
      return;
    }
    if (ev === "getLog") {
      const f = fixturesRef.current?.[idRef.current];
      const lines = f ? [...f.log, ...f.log, ...f.log].map((l, i) => `[${String(i + 1).padStart(3, "0")}] ${l}`) : [];
      (args[0] as (l: string[]) => void)(lines);
      return;
    }
    showToast(`[mock] ${ev} ${JSON.stringify(args[0] ?? {})}`);
  }, [showToast]);
  if (!fixtures) return <main className="landing"><p className="muted">Loading fixtures…</p></main>;
  return (
    <>
      <Room view={fixtures[id]} send={send} connected avatar={avatar} onAvatar={onAvatar} />
      <select className="mockpick" value={id} onChange={(e) => setId(e.target.value as FixtureId)} aria-label="Mock fixture">
        {(Object.keys(FIXTURE_LABELS) as FixtureId[]).map((k) => <option key={k} value={k}>{FIXTURE_LABELS[k]}</option>)}
      </select>
    </>
  );
}

function FixedStack(props: { title: string; stack: number; cta: string; blocked?: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal title={props.title} onClose={props.onClose}>
      <p className="startstack">Starting stack: <b>{fmt(props.stack)}</b></p>
      {props.blocked && <p className="note">{props.blocked}</p>}
      <div className="btn-row">
        <button className="btn" onClick={props.onClose}>Cancel</button>
        <button className="btn call" disabled={!!props.blocked} onClick={() => { props.onConfirm(); props.onClose(); }}>{props.cta}</button>
      </div>
    </Modal>
  );
}

function AmountPrompt(props: { title: string; min: number; max: number; cta: string; onConfirm: (n: number) => void; onClose: () => void }) {
  const [v, setV] = useState(Math.min(props.max, Math.max(props.min, Math.round((props.min + props.max) / 2))));
  const ok = v >= props.min && v <= props.max;
  return (
    <Modal title={props.title} onClose={props.onClose}>
      <p className="muted">Between {fmt(props.min)} and {fmt(props.max)}</p>
      <input type="range" min={props.min} max={props.max} value={Math.min(props.max, Math.max(props.min, v))} style={{ ["--pct" as string]: `${props.max > props.min ? ((Math.min(props.max, Math.max(props.min, v)) - props.min) / (props.max - props.min)) * 100 : 100}%` }} onChange={(e) => setV(Number(e.target.value))} />
      <MoneyInput className="amt wide" value={v} min={props.min} max={props.max} onChange={setV} label="Amount" autoFocus />
      <div className="btn-row">
        <button className="btn" onClick={props.onClose}>Cancel</button>
        <button className="btn call" disabled={!ok} onClick={() => { props.onConfirm(v); props.onClose(); }}>{props.cta}</button>
      </div>
    </Modal>
  );
}

function NamePrompt({ current, onConfirm, onClose }: { current: string; onConfirm: (n: string) => void; onClose: () => void }) {
  const [n, setN] = useState(current);
  const clean = n.trim().replace(/\s+/g, " ");
  return (
    <Modal title="Change your name" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (clean) { if (clean !== current) onConfirm(clean); onClose(); } }}>
        <label className="sr" htmlFor="new-name">Your name</label>
        <input id="new-name" style={{ width: "100%", margin: "10px 0" }} placeholder="Your name" value={n} maxLength={20} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setN(e.target.value)} />
        <p className="muted small">Everyone at the table sees the change in the log.</p>
        <div className="btn-row">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn call" disabled={!clean}>Save</button>
        </div>
      </form>
    </Modal>
  );
}

/** Mute toggle, remembered on this device. Phones show it in the game row so the header keeps room for the name. */
function SoundToggle({ on, set, where }: { on: boolean; set: (on: boolean) => void; where: "top" | "row" }) {
  return (
    <button type="button" className={`btn small soundbtn ${where} ${on ? "" : "muted-snd"}`} aria-pressed={on} onClick={() => set(!on)}
      title={on ? "Sound is on: tap to mute (remembered on this device)" : "Sound is off: tap to turn it on"} aria-label={on ? "Sound on" : "Sound off"}>
      <span aria-hidden="true">{on ? "🔊" : "🔇"}</span><span className="snd-lbl"> Sound</span>
    </button>
  );
}

function Room({ view, send, connected, avatar, onAvatar, onName }: { view: TableView; send: Send; connected: boolean; avatar: string | null; onAvatar: (a: string | null) => void; onName?: (n: string) => void }) {
  setMoneyMode(view.config);
  const dealerWatch = useDealerWatch(view, send);
  useTableSounds(view);
  const [soundOn, setSoundOn] = useSoundOn();
  const [open, setOpen] = useState(false);
  // Wide screens: anyone can fold away the right-hand column; remembered on this device.
  const [sideHidden, setSideHidden] = useState(() => storeGet("hg.sideHidden") === "1");
  const toggleSide = () => setSideHidden((h) => { storeSet("hg.sideHidden", h ? "0" : "1"); return !h; });
  const [tab, setTab] = useState<Tab>("log");
  const [sitSeat, setSitSeat] = useState<number | null>(null);
  const [pickAvatar, setPickAvatar] = useState(false);
  const [pickName, setPickName] = useState(false);
  // The header wraps to two rows on phones, so the menu panel starts below its real height, not a fixed 54px.
  const roomRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLElement>(null);
  const hasBanner = !!dealerWatch.alert || !!view.siteNotice;
  useEffect(() => {
    const top = topRef.current, room = roomRef.current;
    if (!top || !room) return;
    const set = () => room.style.setProperty("--top-h", `${Math.max(0, Math.round(top.getBoundingClientRect().bottom))}px`);
    set();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(set);
    ro.observe(top);
    return () => ro.disconnect();
  }, [open, hasBanner]);
  const seatedCount = view.seats.filter(Boolean).length;
  const me = view.you.seat !== null ? view.seats[view.you.seat] : null;
  const cfg = view.config ?? DEFAULT_CONFIG;
  const isTourney = cfg.mode === "tournament";
  const startStack = view.tournament?.startingStack ?? cfg.tournament.startingStack;
  const lateClosed = view.tournament ? view.tournament.status === "finished" || (view.tournament.status === "running" && !view.tournament.lateRegOpen) : false;
  const changeAvatar = (a: string | null) => { onAvatar(a); send("setAvatar", { avatar: a }); };
  const pendingVariant = view.pendingConfig && view.pendingConfig.variant !== cfg.variant ? view.pendingConfig.variant : null;
  // The break between hands: the result is up and the next deal is scheduled, so the host can still change the game.
  const onBreak = view.status === "playing" && !!view.hand?.winners && view.nextHandInMs != null;
  const copy = () => {
    const url = location.origin + location.pathname + "#" + view.tableId;
    void navigator.clipboard?.writeText(url).catch(() => undefined);
  };

  return (
    <div ref={roomRef} className={`room ${open ? "panel-open" : ""} ${sideHidden ? "side-hidden" : ""}`}>
      {dealerWatch.alert && (
        <div className="ledger-banner" role="alert">
          <span><b>Dealer log warning:</b> {dealerWatch.alert} The host’s record of actions may have been altered.</span>
          <button className="btn small" onClick={dealerWatch.dismiss}>Dismiss</button>
        </div>
      )}
      {view.siteNotice && <div className="site-notice" role="status">{view.siteNotice}</div>}
      <header className="top" ref={topRef}>
        <div className="title">
          <Wordmark /> <code>{view.tableId}</code>
          <span className={`pill ${view.status}`}>{view.status}</span>
          {!connected && <span className="pill warn">reconnecting…</span>}
        </div>
        {/* Its own row on phones, so a long game label can wrap and show in full. */}
        <div className="gamerow">
          {view.you.isHost ? (
            // The select is invisible and sits on top of the text: a native select can't wrap its label, plain text can.
            <label className={`gamepick${onBreak ? " breakglow" : ""}`} title={onBreak ? "Pick the next game now, before the deal" : undefined}>
              <span className="gamepick-text">{VARIANTS[cfg.variant] ? gameLabel(VARIANTS[cfg.variant], cfg) : cfg.variant}</span>
              <span className="gamepick-caret" aria-hidden="true">▾</span>
              <select value={cfg.variant} aria-label="Game"
                onChange={(e) => send("host:config", { variant: e.target.value as VariantId })}>
                {Object.values(VARIANTS).filter((v) => !v.retired || v.id === cfg.variant).map((v) => <option key={v.id} value={v.id}>{gameLabel(v, cfg)}</option>)}
              </select>
            </label>
          ) : <span className="gamename">{VARIANTS[cfg.variant] ? gameLabel(VARIANTS[cfg.variant], cfg) : cfg.variant}</span>}
          <SoundToggle on={soundOn} set={setSoundOn} where="row" />
          {pendingVariant && <span className="pill warn">Next hand: {VARIANTS[pendingVariant] ? gameLabel(VARIANTS[pendingVariant], cfg) : pendingVariant}</span>}
        </div>
        <div className="top-actions">
          {view.you.isHost && view.status === "playing" && <button className="btn small" title="Freeze the game and every clock until you resume" onClick={() => send("host:pause", { paused: true })}>Pause</button>}
          {view.you.isHost && view.status === "paused" && <button className="btn small call" onClick={() => send("host:pause", { paused: false })}>Resume</button>}
          <SoundToggle on={soundOn} set={setSoundOn} where="top" />
          <button className="btn small" onClick={copy}>Copy link</button>
          <button className="btn small sidetoggle" onClick={toggleSide} aria-expanded={!sideHidden} title={sideHidden ? "Show the log, ledger and settings column" : "Hide the side column to give the table more room"}>
            {sideHidden ? "Show panel ‹" : "Hide panel ›"}
          </button>
          <button className="btn small" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Close" : "Menu"}</button>
        </div>
      </header>

      <div className="main">
        <section className="stage">
          <TournamentHud view={view} send={send} />
          {view.status !== "playing" && !view.hand && (
            <details className="rulescard">
              <summary>Table rules: {cfg.mode === "cash" && cfg.houseLimit.enabled ? `house limit ${fmt(cfg.houseLimit.maxBet)} per bet or raise` : "standard betting"}, {isStud(cfg) ? `ante ${fmt(cfg.stud.ante)}` : `blinds ${fmt(cfg.smallBlind)}/${fmt(cfg.bigBlind)}`}</summary>
              <ul>{rulesLines(cfg, cfg.money === "cents").map((l) => <li key={l}>{l}</li>)}</ul>
            </details>
          )}
          <Table view={view} onSit={setSitSeat} onMe={() => setPickAvatar(true)} send={send} />
          {view.you.isHost && view.waitingForDeal && (
            <div className="startrow"><button className="btn call big dealbtn" onClick={() => send("host:deal")}>Deal next hand</button></div>
          )}
          {view.you.isHost && view.status === "waiting" && seatedCount >= 2 && (
            <div className="startrow"><button className="btn call big" onClick={() => send("host:start")}>Start game</button></div>
          )}
          {view.you.isHost && view.pendingAward && <AwardPanel view={view} pa={view.pendingAward} send={send} />}
          <PreActions view={view} onAction={(a) => send("action", a)} />
          <ActionBar view={view} onAction={(a) => send("action", a)} onExtend={() => send("extendTime")} />
          {me && !isTourney && me.stack === 0 && !me.inHand && (
            <p className="note busted" role="status">Out of chips. Ask the dealer to add money.</p>
          )}
          {me && view.you.blindDue && !me.sittingOut && !isTourney && !isStud(cfg) && (
            <div className="blindchoice" role="status">
              <span>{view.you.postBlind ? `You’ll post ${fmt(cfg.bigBlind)} and play the next hand.` : "You’ll be dealt in when the big blind reaches you."}</span>
              <button className="btn small" onClick={() => send("postBlind", { post: !view.you.postBlind })}>
                {view.you.postBlind ? "Wait instead" : `Post ${fmt(cfg.bigBlind)} and play next hand`}
              </button>
            </div>
          )}
          {me && (
            <div className="controls">
              <button className="btn small" onClick={() => send("stand")}>Stand up</button>
              <button className="btn small" onClick={() => send("sitOut", { sittingOut: !me.sittingOut })}>{me.sittingOut ? "Sit in" : "Sit out"}</button>
              <button className="btn small" onClick={() => setPickAvatar(true)}>Avatar</button>
              <button className="btn small" onClick={() => setPickName(true)}>Name</button>
            </div>
          )}
        </section>
        <aside className="side">
          <SidePanel view={view} send={send} tab={tab} setTab={setTab} />
        </aside>
      </div>

      {sitSeat !== null && isTourney && (
        <FixedStack title={`Sit at seat ${sitSeat + 1}`} stack={startStack} cta="Sit down"
          blocked={lateClosed ? "Registration is closed." : undefined}
          onConfirm={() => send("sit", { seat: sitSeat, buyIn: startStack })} onClose={() => setSitSeat(null)} />
      )}
      {sitSeat !== null && !isTourney && (
        <AmountPrompt title={`Sit at seat ${sitSeat + 1}`} min={cfg.minBuyIn} max={cfg.maxBuyIn} cta="Sit down"
          onConfirm={(n) => send("sit", { seat: sitSeat, buyIn: n })} onClose={() => setSitSeat(null)} />
      )}
      {pickName && me && <NamePrompt current={me.name} onConfirm={(n) => { onName?.(n); send("setName", { name: n }); }} onClose={() => setPickName(false)} />}
      {pickAvatar && <AvatarPicker current={me?.avatar ?? avatar} onPick={changeAvatar} onClose={() => setPickAvatar(false)} />}
    </div>
  );
}
