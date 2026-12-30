import Access from './access'
export const dynamic = 'force-dynamic'
import '@fontsource-variable/inter'
import './style.css'
export const metadata = { title: 'Portfolio Pilot', description: 'Personal paper portfolio' }
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {process.env.VERCEL || process.env.PILOT_HOSTED === 'true' ? (
          <Access>{children}</Access>
        ) : (
          children
        )}
      </body>
    </html>
  )
}
