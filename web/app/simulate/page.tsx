import Landscape from '../landscape'
import Simulator from './simulator'
import './simulator.css'
export default function Simulate() {
  return (
    <Simulator hosted={!!process.env.VERCEL || process.env.PILOT_HOSTED === 'true'}>
      <Landscape />
    </Simulator>
  )
}
