import { useMemo } from 'react'
import { CardScaleContext } from './AgentCard'
import { RemotePickCard } from './RemotePickCard'
import { cardStopScale } from './zoom-camera'

/**
 * THE CONSOLE'S POPPED CARD, AT THE DESKTOP'S SIZE (DevicesCanvas.tsx): another
 * machine's agent's card (RemotePickCard.tsx), drawn at the card stop's scale
 * for the view it floats over, as the desktop's devices stop draws it
 * (ZoomView · CardScaleContext). Its own chunk, loaded at the first press: the
 * card's parts are not the console's first load (tests/console-first-load.test.ts).
 */
export default function DevicesPickCard({ view, ...card }: { view: { w: number; h: number; narrow: boolean } } & React.ComponentProps<typeof RemotePickCard>): React.JSX.Element {
  const scale = useMemo(() => ({ scale: cardStopScale(view.w, view.h, view.narrow), narrow: view.narrow }), [view.w, view.h, view.narrow])
  return (
    <CardScaleContext.Provider value={scale}>
      <RemotePickCard {...card} />
    </CardScaleContext.Provider>
  )
}
