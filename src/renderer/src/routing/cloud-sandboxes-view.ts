import type { ProviderOffer, SandboxOrder } from '../../../shared/cloud'

/**
 * WHICH OFFERS AND ORDERS YOUR COMPUTERS SHOWS (CloudSandboxesSection.tsx):
 * official providers that offer sandboxes, and the orders that are not over
 * (a failed one stays, with its sentence, until a newer one takes its place).
 */

export function offeredProviders(providers: readonly ProviderOffer[]): ProviderOffer[] {
  return providers.filter((one) => one.official && one.sandboxes !== null)
}

export function liveOrders(orders: readonly SandboxOrder[]): SandboxOrder[] {
  return orders.filter((one) => one.state !== 'ended')
}

/** An order the user can still take back: Remove is offered on it. */
export const removable = (order: SandboxOrder): boolean => order.state !== 'ended' && order.state !== 'failed'
