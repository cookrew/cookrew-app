/**
 * THE GATE WALK — the render model behind the one Gate Sheet (R28).
 *
 * WHY THIS EXISTS
 * ---------------
 * `decideGate` (shared/gate.ts) answers ONE resource in a fixed order:
 *
 *   exists → public → identity(401) → covers/entitled(403) → priced(402) → serve
 *
 * R28 rules that the user therefore meets ONE sheet that walks that order, and
 * that a step the gate never demands renders DASHED, never hidden. The only way
 * a sheet cannot drift from the protocol is if it is a PICTURE of it — derived,
 * not hand-drawn. This module is that derivation: given what the gate is saying
 * (a phase) and the door the caller came through, it returns the exact rail of
 * steps with their states, and which band each paints. The component renders
 * this and nothing else, so a step it shows and a step the gate demands are the
 * same list by construction.
 *
 * NO PROSE HERE (R14). The model carries structure — which steps, which state,
 * which band variant, the terms, the pin. Every sentence the sheet says is
 * Velvet's, read from shared/marketplace-copy.ts by the component keyed on
 * (door, step id, state). A string baked in here would freeze the wording and
 * make Magpie's fixtures assert copy instead of behaviour.
 *
 * TWO DOORS, ONE WALK (identity v3, G1–G3).
 *   • install — a team the directory LISTS: identify → seat → [pay] → open.
 *     Identity is the Cookrew account; the seat is the registry's 403 rung
 *     (a paid team admits seated accounts only); the pay step is the door's
 *     402 at session start. Seat and pay are ALWAYS present on this door: when
 *     the team is free they are `skip` (dashed), because a sheet that hid them
 *     would be lying about what it did not ask.
 *   • direct — a door the directory does NOT list (a Mac on this Wi-Fi, an
 *     unpublished team): identify → [pay] → open. Identity is this Mac's own
 *     caller key and nothing follows you elsewhere, so there is no seat slot
 *     at all — no registry is involved and none could seat anybody. The pay
 *     slot stays: a dialled paid door still charges at its own 402.
 *
 * The old `call` door (the six-word ceremony) is gone with the ceremony: it had
 * no mount in the renderer and nobody could walk it.
 */

/** Which door the caller came through — it decides the shape of the walk. */
export type GateDoor = 'install' | 'direct'

/**
 * WHICH DOOR — the one decision the install path and the direct path split on.
 *
 * Listed means the address is a published name (`@handle/team`) AND the
 * directory resolved it (GET /v1/doors/@handle/team answered with a door
 * record). Both halves matter: a dialled address has no name for a registry
 * to know, and a name the directory does not answer for is not a team anyone
 * can be seated at. Everything else is DIRECT — this Mac's own key, no
 * account, no seat.
 *
 * Pure, so the desktop sheet and the phone's gate verb cannot disagree about
 * which walk an address takes.
 */
export function gateDoorFor(
  target: { door?: string | null },
  directory: { listed: boolean } | null
): GateDoor {
  return typeof target.door === 'string' && target.door.length > 0 && directory?.listed === true
    ? 'install'
    : 'direct'
}

