import { useEffect, useRef, useState } from 'react'
import { useTempus } from 'tempus/react'

// `visibility` with a ref whose element mounts later: the callback doesn't run
// while the box isn't rendered, starts when it mounts and is on screen, and
// stops again when it unmounts or scrolls away.
function LateBox() {
  const [mounted, setMounted] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const runsRef = useRef<HTMLOutputElement>(null)
  const runs = useRef(0)
  const angle = useRef(0)

  useTempus(
    ({ deltaTime }) => {
      runs.current++
      if (runsRef.current) {
        runsRef.current.textContent = `${runs.current} runs`
      }
      if (boxRef.current) {
        angle.current = (angle.current + deltaTime * 0.09) % 360
        boxRef.current.style.rotate = `${angle.current}deg`
      }
    },
    { visibility: boxRef, label: 'late box' }
  )

  return (
    <section id="late-box">
      <button type="button" onClick={() => setMounted(!mounted)}>
        {mounted ? 'Unmount box' : 'Mount box'}
      </button>
      <output ref={runsRef}>0 runs</output>
      {mounted && <div ref={boxRef} className="box" />}
    </section>
  )
}

export default function App() {
  const [count, setCount] = useState(0)

  useEffect(() => {
    const interval = setInterval(() => {
      setCount(count + 1)
    }, 1000)

    return () => clearInterval(interval)
  }, [count])

  useTempus(
    ({ time, deltaTime }) => {
      console.log(count, time, deltaTime)
    },
    {
      fps: 10,
    }
  )

  return <LateBox />
}
