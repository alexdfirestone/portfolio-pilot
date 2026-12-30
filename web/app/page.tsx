import Dashboard from './dashboard'
import Landscape from './landscape'
export default function Page() {
  return (
    <Dashboard hosted={!!process.env.VERCEL || process.env.PILOT_HOSTED === 'true'}>
      <Landscape />
    </Dashboard>
  )
}
