import { useMemo, type ReactNode } from 'react'
import { cookrew } from '../api'
import { RoomsProvider } from './RoomsSurface'
import { desktopRooms, type RoomsApi } from './rooms-transport'

/**
 * THE DESKTOP'S ROOMS: the shared rooms surface (RoomsSurface.tsx) over this
 * window's bridge (rooms:* and room:* IPC, owner's window only). Nothing
 * changes on a bridge without the rooms channels, or before a sign-in.
 */
export function DesktopRooms({ username, children }: { readonly username: string | null; readonly children: ReactNode }): React.JSX.Element {
  const transport = useMemo(() => (typeof window === 'undefined' ? null : desktopRooms(cookrew() as RoomsApi)), [])
  return (
    <RoomsProvider transport={transport} me={username}>
      {children}
    </RoomsProvider>
  )
}
