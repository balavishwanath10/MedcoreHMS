# MedCoreHMS — Video Walkthrough Outline (5–8 Minutes)

1. **Introduction & Architecture (0:00–1:00):**
   - Show unified root repository (`src/client`, `src/server`, `src/shared`), `/api/health`, and Swagger UI at `/api/docs`.
2. **Hospital Governance & Multi-Tenancy (1:00–2:00):**
   - Log in as `SUPER_ADMIN` / `HOSPITAL_ADMIN`, show Metro Health vs St. Jude isolation and department/doctor setup.
3. **Appointments, EMR & Prescriptions (2:00–3:30):**
   - Demonstrate doctor schedule, conflict-protected booking, append-only encounter, prescription issuance, and signed PDF 1.4 download.
4. **Laboratory & Pharmacy (3:30–4:45):**
   - Submit lab result, demonstrate abnormal flag evaluation and approval gate, then pharmacy FEFO dispensing and 30-day expiry view.
5. **Billing & Verified Payments (4:45–5:30):**
   - Create invoice (0% default tax), demonstrate role restriction on manual cash payments, and review webhook security design.
6. **Patient Portal, Analytics, Search & Notifications (5:30–7:00):**
   - Switch to `PATIENT` view (`/patient-portal`) showing approved-only lab reports and pending payment intent.
   - Open `/dashboard` (Recharts analytics) and `/search` (debounced role-filtered search).
7. **Testing, Coverage & Next Steps (7:00–7:30):**
   - Show `coverage/index.html` (70.14% coverage, 354 passing tests) and mention pending MongoDB Atlas closeout checklist.
