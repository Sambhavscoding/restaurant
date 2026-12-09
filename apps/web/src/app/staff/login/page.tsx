import { StaffLoginForm } from "@/features/staff-auth/StaffLoginForm";

export default function StaffLoginPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Staff Portal</h1>
        <p>Sign in with your pre-provisioned restaurant email.</p>
      </header>
      <StaffLoginForm />
    </main>
  );
}
