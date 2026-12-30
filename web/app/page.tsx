import Access from './access'
import Dashboard from './dashboard'
import Landscape from './landscape'
export default function Page() {
  const page = (
    <Dashboard hosted={!!process.env.VERCEL || process.env.PILOT_HOSTED === 'true'}>
      <Landscape />
    </Dashboard>
  )
  return process.env.VERCEL || process.env.PILOT_HOSTED === 'true' ? <Access>{page}</Access> : page
}
