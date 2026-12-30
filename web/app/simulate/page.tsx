import Access from '../access'
import Landscape from '../landscape'
import Simulator from './simulator'
import './simulator.css'
export default function Simulate() {
  const page = (
    <Simulator hosted={!!process.env.VERCEL || process.env.PILOT_HOSTED === 'true'}>
      <Landscape />
    </Simulator>
  )
  return process.env.VERCEL || process.env.PILOT_HOSTED === 'true' ? <Access>{page}</Access> : page
}
