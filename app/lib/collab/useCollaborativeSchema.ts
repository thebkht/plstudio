"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import type { Schema } from "@/app/lib/schema";
import { applySchemaToYDoc, createReadCache, isEmptyDoc, schemaFromYDoc, schemaRoot } from "./ydoc";
import { aliasFor, createCursorStore, deviceId, peerColor, samePeers, type CollabUser, type CursorPoint, type Peer } from "./presence";
import { createSyncStore, revisionFromStateless } from "./sync";
import { withBase } from "@/app/lib/base-path";

export type { CollabUser, Peer } from "./presence";
export { peerColor } from "./presence";
export type CollabStatus = "local" | "connecting" | "connected" | "disconnected";


/**
 * Owns the shared document and presents the same surface the designer already
 * used for local state: a `Schema` plus `commit(next)`, `undo`, `redo`. The
 * designer's ~40 commit call sites are unchanged by design.
 *
 * The `Y.Doc` exists even with no server. When `NEXT_PUBLIC_COLLAB=off` or the
 * collab socket is unreachable, this degrades to single-player editing and the
 * designer's explicit save (`PUT`) is the only durability path.
 */
/** On unless switched off at build time — static, so the server and client agree on the initial `status`. */
const collabEnabled = process.env.NEXT_PUBLIC_COLLAB !== "off";
/** Same origin as the page, on the path `server.ts` serves Hocuspocus from (`COLLAB_PATH`). */
const collabUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${withBase("/collab")}`;

export function useCollaborativeSchema({
  projectId,
  initialSchema,
  readOnly = false,
  user,
  shareToken,
  workspaceSlug,
}: {
  projectId: string;
  initialSchema: Schema;
  readOnly?: boolean;
  user?: CollabUser | null;
  shareToken?: string;
  workspaceSlug?: string;
}) {
  /**
   * This browser, not the account: what tells apart a team sharing one login.
   * Lazy rather than an effect, because `identity` must exist on the first
   * client render — without it the doc is seeded before the server syncs, and
   * the CRDT merge duplicates every table. Nothing renders it on the server.
   */
  const [device] = useState(() => (typeof window === "undefined" ? null : deviceId()));
  // Identity-stable: a fresh `user` object each render would otherwise tear the
  // socket down and rebuild it on every keystroke.
  const identity = useMemo(
    () => (user && device ? { id: user.id, name: user.name, image: user.image ?? null, device, alias: aliasFor(device) } : null),
    [device, user?.id, user?.name, user?.image],
  );
  const ydoc = useMemo(() => new Y.Doc(), [projectId]);
  /** Tags local transactions so the undo manager can ignore everyone else's edits. */
  const localOrigin = useMemo(() => Symbol("local"), [projectId]);

  const revisionRef = useRef(initialSchema.revision);
  const [schema, setSchemaState] = useState<Schema>(initialSchema);
  const [status, setStatus] = useState<CollabStatus>(collabEnabled ? "connecting" : "local");
  const [peers, setPeers] = useState<Peer[]>([]);
  /** Stable for the hook's lifetime: consumers subscribe once, and cursor moves never touch React state. */
  const [cursors] = useState(createCursorStore);
  /** Stable likewise: an acknowledged edit tells the save pipeline, not every `useSchema()` consumer. */
  const [sync] = useState(createSyncStore);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const providerRef = useRef<HocuspocusProvider | null>(null);
  const undoRef = useRef<Y.UndoManager | null>(null);

  // Held in a ref because it is a seed, not a subscription: re-seeding on every
  // server render would fight concurrent edits.
  const seedRef = useRef(initialSchema);
  seedRef.current = initialSchema;

  /**
   * An empty document does not mean an empty schema — before the first sync it
   * only means "not loaded yet", and if the collab service is unreachable that
   * is the *permanent* state. Projecting it would blank the canvas and let a
   * save overwrite the stored schema with nothing, so until the doc holds
   * anything we present the server's copy instead.
   */
  /**
   * Lives as long as the doc: it is what lets an unchanged table come back as
   * the *same* object across reads, so the designer's memoised cards hold
   * instead of every card re-rendering on every keystroke.
   */
  const readCache = useMemo(() => createReadCache(), [ydoc]);
  const readSchema = useCallback(
    () => isEmptyDoc(ydoc)
      ? { ...seedRef.current, id: projectId, revision: revisionRef.current }
      : schemaFromYDoc(ydoc, { id: projectId, revision: revisionRef.current }, readCache),
    [projectId, readCache, ydoc],
  );

  /**
   * Seeding must never race the server. Writing the initial schema into a doc
   * that is about to receive the server's copy does not overwrite it — the CRDT
   * *merges* both, duplicating every table. So a connected client seeds only
   * once the server has said the document is genuinely empty.
   */
  const seedIfEmpty = useCallback(() => {
    if (isEmptyDoc(ydoc)) applySchemaToYDoc(ydoc, seedRef.current);
  }, [ydoc]);

  // Mirror every document change — local or remote — into React state.
  useEffect(() => {
    /*
     * One commit is several transactions -- a drag release plus the
     * normalisation passes behind it -- and projecting each one separately
     * renders the designer once per transaction. Coalescing to a microtask
     * rather than a frame keeps the local echo within the same task, so
     * typing still lands immediately.
     */
    let queued = false;
    /*
     * A background tab still receives every remote edit, and projecting it
     * there re-reads the whole document and re-validates the schema for a
     * canvas nobody can see -- with several projects open on one machine, that
     * is most of its CPU. The Y.Doc keeps integrating updates either way, so
     * nothing is lost; the projection just waits until the tab is shown.
     * Local transactions always project, so this client's own edits are never
     * the stale ones.
     */
    let stale = false;
    const sync = () => { stale = false; setSchemaState(readSchema()); };
    const schedule = (_update: Uint8Array, origin: unknown) => {
      if (document.hidden && origin !== localOrigin) { stale = true; return; }
      if (queued) return;
      queued = true;
      queueMicrotask(() => { queued = false; sync(); });
    };
    const onVisible = () => { if (!document.hidden && stale) sync(); };
    ydoc.on("update", schedule);
    document.addEventListener("visibilitychange", onVisible);
    // With no server, nothing else will ever populate this doc.
    if (!collabEnabled || !identity) seedIfEmpty();
    sync();
    return () => { ydoc.off("update", schedule); document.removeEventListener("visibilitychange", onVisible); };
  }, [identity, localOrigin, readSchema, seedIfEmpty, ydoc]);

  // The undo manager is built after seeding, so the seed itself is never undoable.
  useEffect(() => {
    const manager = new Y.UndoManager(Object.values(schemaRoot(ydoc)), { trackedOrigins: new Set([localOrigin]), captureTimeout: 350 });
    const refresh = () => { setCanUndo(manager.canUndo()); setCanRedo(manager.canRedo()); };
    manager.on("stack-item-added", refresh);
    manager.on("stack-item-popped", refresh);
    manager.on("stack-cleared", refresh);
    undoRef.current = manager;
    return () => { manager.destroy(); undoRef.current = null; };
  }, [localOrigin, ydoc]);

  useEffect(() => {
    if (!collabEnabled || !identity) return;
    const query = new URLSearchParams({ projectId });
    if (workspaceSlug) query.set("workspace", workspaceSlug);
    if (shareToken) query.set("shareToken", shareToken);

    // The three facts `sync` is the conjunction of; each arrives on its own callback.
    let connected = false;
    let handshaken = false;
    let unsynced = 0;
    const report = () => sync.set(connected && handshaken && unsynced === 0);

    const provider = new HocuspocusProvider({
      url: collabUrl(),
      name: `project:${projectId}`,
      document: ydoc,
      // Minted per connection by a route that reuses the existing session helpers,
      // so authorization is never decided twice.
      token: async () => {
        const response = await fetch(withBase(`/api/collab/token?${query}`));
        if (!response.ok) throw new Error("Not authorized for this project");
        return ((await response.json()) as { token: string }).token;
      },
      onStatus: ({ status: next }) => {
        setStatus(next === "connected" ? "connected" : next === "connecting" ? "connecting" : "disconnected");
        connected = next === "connected";
        if (!connected) handshaken = false;
        report();
      },
      onAuthenticationFailed: () => { setStatus("disconnected"); connected = false; report(); },
      // Only now is "empty" trustworthy: the server has sent everything it has.
      onSynced: ({ state }) => { seedIfEmpty(); handshaken = state; report(); },
      onUnsyncedChanges: ({ number }) => { unsynced = number; report(); },
      /*
       * The server bumps `revision` every time it stores the document, and says
       * so here. Ref only: the number matters to the next `PUT`, not to anything
       * drawn, and a new `schema` identity every store would re-validate and
       * re-route the whole diagram for it. `max`, because the server's revision
       * only climbs and this can arrive after the response to a later `PUT`.
       */
      onStateless: ({ payload }) => { revisionRef.current = Math.max(revisionRef.current, revisionFromStateless(payload) ?? 0); },
    });
    providerRef.current = provider;

    provider.setAwarenessField("user", identity);
    provider.setAwarenessField("color", peerColor(identity.device));

    const awareness = provider.awareness;
    const readPeers = () => {
      if (!awareness) return;
      const states = [...awareness.getStates().entries()]
        .filter(([clientId, state]) => clientId !== awareness.clientID && (state as Peer).user)
        .map(([clientId, state]) => [clientId, state as Omit<Peer, "clientId"> & { cursor?: CursorPoint | null; selectedId?: string | null }] as const);
      const next = states.map(([clientId, peer]) => ({
        clientId,
        user: peer.user,
        color: peer.color ?? peerColor(peer.user.device ?? peer.user.id),
        // A peer on a build that predates multi-selection still sends the
        // single `selectedId`; read either shape rather than losing them.
        selectedIds: Array.isArray(peer.selectedIds) ? peer.selectedIds : peer.selectedId ? [peer.selectedId] : [],
      }));
      // `peers` is read by the designer itself, so it only changes when the
      // roster or someone's selection does; a pointer move goes to `cursors`,
      // which only the cursor layer subscribes to.
      setPeers((current) => (samePeers(current, next) ? current : next));
      cursors.set(new Map(states.flatMap(([clientId, peer]) => (peer.cursor ? [[clientId, peer.cursor] as const] : []))));
    };
    /**
     * A remote cursor fires an awareness change per frame; coalesce to one
     * frame, the same way `setCursor` below coalesces the send side.
     */
    let peersFrame: number | null = null;
    const syncPeers = () => {
      if (peersFrame !== null) return;
      peersFrame = requestAnimationFrame(() => {
        peersFrame = null;
        readPeers();
      });
    };
    awareness?.on("change", syncPeers);
    readPeers();

    return () => {
      awareness?.off("change", syncPeers);
      if (peersFrame !== null) cancelAnimationFrame(peersFrame);
      provider.destroy();
      providerRef.current = null;
      sync.set(false);
      setPeers([]);
      cursors.set(new Map());
      setStatus(collabEnabled ? "connecting" : "local");
    };
  }, [cursors, identity, projectId, seedIfEmpty, shareToken, sync, workspaceSlug, ydoc]);

  const commit = useCallback(
    (next: Schema) => { if (!readOnly) applySchemaToYDoc(ydoc, next, localOrigin); },
    [localOrigin, readOnly, ydoc],
  );

  const undo = useCallback(() => { undoRef.current?.undo(); }, []);
  const redo = useCallback(() => { undoRef.current?.redo(); }, []);

  /** The server owns `revision`; it lives beside the document, never inside it. */
  const setRevision = useCallback((revision: number) => {
    revisionRef.current = revision;
    setSchemaState((current) => (current.revision === revision ? current : { ...current, revision }));
  }, []);

  /** What the next `PUT` should claim to be based on -- fresher than `schema.revision`, which only a render updates. */
  const getRevision = useCallback(() => revisionRef.current, []);

  // Cursor moves are per-pointermove; coalesce them to one frame so presence
  // never becomes the reason the canvas drops frames.
  const cursorFrame = useRef<number | null>(null);
  const pendingCursor = useRef<{ x: number; y: number } | null>(null);
  const setCursor = useCallback((point: { x: number; y: number } | null) => {
    const provider = providerRef.current;
    if (!provider) return;
    if (!point) { provider.setAwarenessField("cursor", null); return; }
    pendingCursor.current = point;
    if (cursorFrame.current !== null) return;
    cursorFrame.current = requestAnimationFrame(() => {
      cursorFrame.current = null;
      providerRef.current?.setAwarenessField("cursor", pendingCursor.current);
    });
  }, []);

  const setSelection = useCallback((selectedIds: string[]) => { providerRef.current?.setAwarenessField("selectedIds", selectedIds); }, []);

  useEffect(() => () => { if (cursorFrame.current !== null) cancelAnimationFrame(cursorFrame.current); }, []);

  return { schema, commit, undo, redo, canUndo, canRedo, setRevision, getRevision, sync, status, peers, self: identity, cursors, setCursor, setSelection };
}
