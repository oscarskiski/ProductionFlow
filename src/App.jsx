import { Routes, Route, Navigate, Outlet } from 'react-router-dom'
import { useAppData } from './store/AppDataContext'
import LoginScreen from './screens/LoginScreen'
import DashboardScreen from './screens/DashboardScreen'
import PriorityScreen from './screens/PriorityScreen'
import ScheduleScreen from './screens/ScheduleScreen'
import ConstraintScreen from './screens/ConstraintScreen'
import PlannerScreen from './screens/PlannerScreen'
import WeekPlanScreen from './screens/WeekPlanScreen'
import DispatchScreen from './screens/DispatchScreen'
import TrackingScreen from './screens/TrackingScreen'
import ProductsScreen from './screens/ProductsScreen'
import MachinesScreen from './screens/MachinesScreen'
import CostingScreen from './screens/CostingScreen'
import CuttingChangesScreen from './screens/CuttingChangesScreen'
import CustomersScreen from './screens/CustomersScreen'
import OptionsScreen from './screens/OptionsScreen'
import ImportScreen from './screens/ImportScreen'
import ReconcileScreen from './screens/ReconcileScreen'
import MESStationScreen from './screens/MESStationScreen'
import RoleGate from './components/RoleGate'
import DailyCheckModal from './components/DailyCheckModal'
import { MessagesProvider } from './store/MessagesContext'

// Every screen except Login needs a login the database has confirmed.
function RequireLogin() {
  const { user } = useAppData()
  return user ? <Outlet /> : <Navigate to="/login" replace />
}

function App() {
  const { user } = useAppData()
  return (
    <div className="min-h-screen" style={{ backgroundColor: '#F5F3EF' }}>
      {/* Keyed on the login so messages reload for whoever signs in. */}
      <MessagesProvider key={user?.id || 'signed-out'}>
      <Routes>
        <Route path="/login" element={<LoginScreen />} />
        <Route element={<RequireLogin />}>
        <Route path="/dashboard" element={<DashboardScreen />} />
        <Route path="/priority" element={<PriorityScreen />} />
        <Route path="/schedule" element={<ScheduleScreen />} />
        <Route path="/constraint" element={<ConstraintScreen />} />
        <Route path="/planner" element={
          <RoleGate allow={['Boss', 'Manager']}>
            <PlannerScreen />
          </RoleGate>
        } />
        <Route path="/week" element={<WeekPlanScreen />} />
        <Route path="/dispatch" element={<DispatchScreen />} />
        <Route path="/tracking" element={<TrackingScreen />} />
        <Route path="/products" element={
          <RoleGate allow={['Boss', 'Manager']}>
            <ProductsScreen />
          </RoleGate>
        } />
        <Route path="/machines" element={
          <RoleGate allow={['Boss', 'Manager']}>
            <MachinesScreen />
          </RoleGate>
        } />
        <Route path="/cutting-changes" element={
          <RoleGate allow={['Boss', 'Manager']}>
            <CuttingChangesScreen />
          </RoleGate>
        } />
        <Route path="/costing" element={
          <RoleGate allow={['Boss']}>
            <CostingScreen />
          </RoleGate>
        } />
        <Route path="/customers" element={
          <RoleGate allow={['Boss', 'Manager']}>
            <CustomersScreen />
          </RoleGate>
        } />
        <Route path="/options" element={
          <RoleGate allow={['Boss']}>
            <OptionsScreen />
          </RoleGate>
        } />
        <Route path="/import" element={
          <RoleGate allow={['Boss', 'Manager']}>
            <ImportScreen />
          </RoleGate>
        } />
        <Route path="/reconcile" element={
          <RoleGate allow={['Boss', 'Manager']}>
            <ReconcileScreen />
          </RoleGate>
        } />
        <Route path="/mes-station" element={<MESStationScreen />} />
        </Route>
        <Route path="/" element={<Navigate to="/login" replace />} />
      </Routes>
      {user && <DailyCheckModal />}
      </MessagesProvider>
    </div>
  )
}

export default App
