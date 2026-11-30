import { BrowserRouter as Router, Routes, Route } from 'react-router-dom'
import { AuthProvider } from './hooks/useAuth'
import { CurrentSeasonProvider } from './hooks/useCurrentSeason'
import HomePage from './pages/HomePage'
import LoginPage from './pages/LoginPage'
import RegisterPage from './pages/RegisterPage'
import ResetPasswordPage from './pages/ResetPasswordPage'
import PickSheetPage from './pages/PickSheetPage'
import AnonymousPicksPage from './pages/AnonymousPicksPage'
import LeaderboardPage from './pages/LeaderboardPage'
import HistoryPage from './pages/HistoryPage'
import AdminDashboard from './pages/AdminDashboard'
import ProfilePage from './pages/ProfilePage'
import BlogPage from './pages/BlogPage'
import BlogPostPage from './pages/BlogPostPage'
import BlogEditorPage from './pages/BlogEditorPage'
import GamesPage from './pages/GamesPage'
import RulesPage from './pages/RulesPage'
import UnsubscribePage from './pages/UnsubscribePage'
import SeasonRecapPage from './pages/SeasonRecapPage'
import UpdateBanner from './components/UpdateBanner'

function App() {
  console.log('🚀 [STARTUP] App component rendering')
  
  return (
    <AuthProvider>
      <CurrentSeasonProvider>
      <Router>
        <div className="min-h-screen bg-[#F8F7F3]">
          <UpdateBanner />
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/picks" element={<PickSheetPage />} />
            <Route path="/anonymous-picks" element={<AnonymousPicksPage />} />
            <Route path="/leaderboard" element={<LeaderboardPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/rules" element={<RulesPage />} />
            <Route path="/season-recap" element={<SeasonRecapPage />} />
            <Route path="/season-recap/:season" element={<SeasonRecapPage />} />
            <Route path="/unsubscribe" element={<UnsubscribePage />} />
            <Route path="/records" element={<HistoryPage initialTab="records" />} />
            <Route path="/games" element={<GamesPage />} />
            <Route path="/games/:season/:week" element={<GamesPage />} />
            <Route path="/admin" element={<AdminDashboard />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/blog" element={<BlogPage />} />
            <Route path="/blog/:slug" element={<BlogPostPage />} />
            <Route path="/admin/blog/new" element={<BlogEditorPage />} />
            <Route path="/admin/blog/edit/:postId" element={<BlogEditorPage />} />
          </Routes>
        </div>
      </Router>
      </CurrentSeasonProvider>
    </AuthProvider>
  )
}

export default App