import { describe, it, expect, afterEach } from 'vitest'
import { subscribeLoop, notifyLoop, listenerCount } from './loop-events.server'

describe('loop-events', () => {
  const subscriptions: Array<() => void> = []

  afterEach(() => {
    for (const unsub of subscriptions) unsub()
    subscriptions.length = 0
  })

  it('delivers notifications to subscribers of the same loop', () => {
    const received: string[] = []
    const unsub = subscribeLoop('loop-a', (id) => received.push(id))
    subscriptions.push(unsub)

    notifyLoop('loop-a')
    expect(received).toEqual(['loop-a'])
  })

  it('does not deliver notifications to subscribers of other loops', () => {
    const received: string[] = []
    const unsub = subscribeLoop('loop-a', (id) => received.push(id))
    subscriptions.push(unsub)

    notifyLoop('loop-b')
    expect(received).toEqual([])
  })

  it('stops delivering after unsubscribe', () => {
    let count = 0
    const unsub = subscribeLoop('loop-a', () => count++)
    subscriptions.push(unsub)

    notifyLoop('loop-a')
    expect(count).toBe(1)

    unsub()
    notifyLoop('loop-a')
    expect(count).toBe(1)
  })

  it('reports the correct listener count', () => {
    const unsub1 = subscribeLoop('count-a', () => {})
    const unsub2 = subscribeLoop('count-a', () => {})
    const unsub3 = subscribeLoop('count-b', () => {})
    subscriptions.push(unsub1, unsub2, unsub3)

    expect(listenerCount('count-a')).toBe(2)
    expect(listenerCount('count-b')).toBe(1)
    expect(listenerCount('count-c')).toBe(0)
  })

  it('delivers to multiple subscribers of the same loop', () => {
    let aCount = 0
    let bCount = 0
    const unsubA = subscribeLoop('loop-multi', () => aCount++)
    const unsubB = subscribeLoop('loop-multi', () => bCount++)
    subscriptions.push(unsubA, unsubB)

    notifyLoop('loop-multi')
    expect(aCount).toBe(1)
    expect(bCount).toBe(1)
  })
})
