import type { RemoteMachineAnswer } from '../../../shared/remote-machine-calls'

/**
 * HOW THIS PAGE CALLS ANOTHER MACHINE, WHERE THE APP'S OWN CALL IS NOT THERE.
 *
 * A popped card on the devices stop reads and answers its agent on that machine
 * (RemotePickCard.tsx · use-remote-machine.ts · callRemote). The desktop and a
 * machine's page do it through the app's own call (cookrew().callMachine). The
 * console's Devices level has no machine in scope and no app loaded: it hands
 * in its relay's call (relay-machine-call.ts · relayMachines) here, keyed by
 * the machine's id as that call always is, and takes it back when it goes.
 *
 * Console-safe on purpose: no import that reaches the app (tests/console-first-load.test.ts).
 */
export type MachineCall = (machineId: string, method: 'GET' | 'POST', route: string, body?: Record<string, unknown>) => Promise<RemoteMachineAnswer>

let held: MachineCall | null = null

/** The page's own way to call a machine; null lets go of it. */
export function setMachineCaller(next: MachineCall | null): void {
  held = next
}

export const machineCaller = (): MachineCall | null => held
