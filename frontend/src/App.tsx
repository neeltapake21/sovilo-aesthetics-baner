import { Route, Routes } from "react-router-dom";
import { Layout } from "./components/layout/Layout";
import { Home } from "./pages/Home";
import { Services } from "./pages/Services";
import { About } from "./pages/About";
import { Contact } from "./pages/Contact";
import { AppointmentBooking } from "./pages/AppointmentBooking";
import { AppointmentTicket } from "./pages/AppointmentTicket";
import { ReviewPage } from "./pages/ReviewPage";
import { AdminLogin } from "./pages/admin/AdminLogin";
import { AdminDashboard } from "./pages/admin/AdminDashboard";

function App() {
  return (
    <Routes>
      {/* Public Patient Facing Routes (with Layout Header & Footer) */}
      <Route
        path="/"
        element={
          <Layout>
            <Home />
          </Layout>
        }
      />
      <Route
        path="/services"
        element={
          <Layout>
            <Services />
          </Layout>
        }
      />
      <Route
        path="/about"
        element={
          <Layout>
            <About />
          </Layout>
        }
      />
      <Route
        path="/contact"
        element={
          <Layout>
            <Contact />
          </Layout>
        }
      />
      <Route
        path="/appointment"
        element={
          <Layout>
            <AppointmentBooking />
          </Layout>
        }
      />
      <Route
        path="/ticket/:ticketToken"
        element={
          <Layout>
            <AppointmentTicket />
          </Layout>
        }
      />
      <Route
        path="/review"
        element={
          <Layout>
            <ReviewPage />
          </Layout>
        }
      />
      <Route
        path="/review/:token"
        element={
          <Layout>
            <ReviewPage />
          </Layout>
        }
      />

      {/* Admin CMS Portal Routes (Focused Full-Screen Layout) */}
      <Route path="/admin/login" element={<AdminLogin />} />
      <Route path="/admin/dashboard" element={<AdminDashboard />} />
    </Routes>
  );
}

export default App;
