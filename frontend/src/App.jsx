import { lazy, Suspense } from 'react'
const OnelinkCallback = lazy(() => import('./components/auth/OnelinkCallback'))
const WechatQrComplete = lazy(() => import('./components/auth/WechatQrComplete'))
const Home = lazy(() => import('./pages/Home'))
const CompositionEditorPage = lazy(() => import('./pages/CompositionEditorPage'))
const SharedCanvasPage = lazy(() => import('./pages/SharedCanvasPage'))
import { parseCanvasShareRoute } from './components/canvas/CanvasShareLink'
import LiquidGlassDefs from './components/LiquidGlassDefs'
import GlobalToast from './components/feedback/GlobalToast'
import AppPageBoundary from './components/feedback/AppPageBoundary'
import VideoEditNotice from './components/video-edit/VideoEditNotice'

function App({ onelinkCallback }) {
  const shareRoute = parseCanvasShareRoute(window.location.pathname)

  if (onelinkCallback) {
    return <Suspense fallback={null}><OnelinkCallback capture={onelinkCallback} /></Suspense>
  }

  if (window.location.pathname === '/auth/wechat/qr-complete') {
    return <Suspense fallback={null}><WechatQrComplete /></Suspense>
  }

  return (
    <>
      <LiquidGlassDefs />
      <Suspense fallback={null}>
        {shareRoute ? (
          <SharedCanvasPage token={shareRoute.token} />
        ) : window.location.pathname.replace(/\/+$/, '') === '/editor' ? (
          <CompositionEditorPage />
        ) : (
          <AppPageBoundary key="home">
            <Home />
          </AppPageBoundary>
        )}
      </Suspense>
      <GlobalToast />
      <VideoEditNotice />
    </>
  )
}

export default App
