import { notFound } from 'next/navigation'
import Landscape from '../landscape'
import Accounts from './accounts'
import './accounts.css'

export default function Page() {
  if (!process.env.VERCEL && process.env.PILOT_HOSTED !== 'true') notFound()
  return (
    <Accounts>
      <Landscape />
    </Accounts>
  )
}
