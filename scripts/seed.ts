import bcrypt from 'bcryptjs';
import { connectDatabase, disconnectDatabase } from '../src/server/config/database.js';
import { logger } from '../src/server/utils/logger.js';
import { Hospital } from '../src/server/models/Hospital.js';
import { User } from '../src/server/models/User.js';
import { Department } from '../src/server/models/Department.js';
import { DoctorProfile } from '../src/server/models/DoctorProfile.js';
import { PatientProfile } from '../src/server/models/PatientProfile.js';
import { Appointment } from '../src/server/models/Appointment.js';

/**
 * Repeatable, idempotent demo seed meeting PRD minimum:
 * - 2 hospitals
 * - 8+ doctors across specialisations
 * - 30+ synthetic patients
 * - 2 weeks of appointment history
 * - Credentials for all 9 PRD roles (NEVER runs automatically in production)
 */
export async function runSeed(): Promise<{ success: boolean; counts: Record<string, number> }> {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PRODUCTION_SEED !== 'true') {
    logger.warn('Refusing to run demo seed in production environment');
    return { success: false, counts: {} };
  }

  logger.info('--- Commencing MedCoreHMS Demo Seed (Idempotent) ---');

  const connection = await connectDatabase();
  if (!connection) {
    logger.warn('MongoDB connection is unavailable. Cannot run database seed.');
    return { success: false, counts: {} };
  }

  const counts: Record<string, number> = {
    hospitalsCreated: 0,
    usersCreated: 0,
    departmentsCreated: 0,
    doctorsCreated: 0,
    patientsCreated: 0,
    appointmentsCreated: 0,
  };

  // Demo password loaded from env or default demo-only passphrase (never logged!)
  const demoPassword = process.env.DEMO_SEED_PASSWORD || 'MedCoreDemo!2026';
  const passwordHash = await bcrypt.hash(demoPassword, 12);

  try {
    // 1. Seed 2 Hospitals
    const hospitalSpecs = [
      {
        name: 'Metro Health General Hospital',
        code: 'METRO',
        slug: 'metro-health-general',
        email: 'contact@metrohealth.local',
        phone: '+1-555-0100',
        address: {
          street: '100 Medical Center Blvd',
          city: 'Metropolis',
          state: 'NY',
          postalCode: '10001',
          country: 'USA',
        },
        licenseNumber: 'HOSP-LIC-METRO-001',
        status: 'ACTIVE' as const,
        settings: {
          timezone: 'America/New_York',
          currency: 'USD',
          appointmentSlotDurationMinutes: 30,
          allowPatientPortalRegistration: true,
        },
      },
      {
        name: 'St. Jude Community Hospital',
        code: 'STJUDE',
        slug: 'st-jude-community',
        email: 'info@stjude.local',
        phone: '+1-555-0200',
        address: {
          street: '500 Hope Avenue',
          city: 'Star City',
          state: 'CA',
          postalCode: '90210',
          country: 'USA',
        },
        licenseNumber: 'HOSP-LIC-STJUDE-002',
        status: 'ACTIVE' as const,
        settings: {
          timezone: 'America/Los_Angeles',
          currency: 'USD',
          appointmentSlotDurationMinutes: 30,
          allowPatientPortalRegistration: true,
        },
      },
    ];

    const hospitals: any[] = [];
    for (const hSpec of hospitalSpecs) {
      let hospital = await Hospital.findOne({ code: hSpec.code });
      if (!hospital) {
        hospital = await Hospital.create(hSpec);
        counts.hospitalsCreated++;
      }
      hospitals.push(hospital);
    }

    const [hospitalA, hospitalB] = hospitals;

    // 2. Seed Departments
    const deptSpecs = [
      { hospitalId: hospitalA._id, name: 'Cardiology', code: 'CARD', description: 'Cardiac care' },
      { hospitalId: hospitalA._id, name: 'Pediatrics', code: 'PED', description: 'Child care' },
      { hospitalId: hospitalA._id, name: 'Neurology', code: 'NEUR', description: 'Neurology care' },
      { hospitalId: hospitalA._id, name: 'Orthopedics', code: 'ORTH', description: 'Bone & joint' },
      { hospitalId: hospitalB._id, name: 'Cardiology', code: 'CARD', description: 'Heart Institute' },
      { hospitalId: hospitalB._id, name: 'General Medicine', code: 'GENM', description: 'Primary care' },
      { hospitalId: hospitalB._id, name: 'Dermatology', code: 'DERM', description: 'Skin care' },
      { hospitalId: hospitalB._id, name: 'Oncology', code: 'ONCO', description: 'Cancer care' },
    ];

    const deptMap = new Map<string, any>();
    for (const d of deptSpecs) {
      let dept = await Department.findOne({ hospitalId: d.hospitalId, code: d.code });
      if (!dept) {
        dept = await Department.create({ ...d, isActive: true });
        counts.departmentsCreated++;
      }
      deptMap.set(`${d.hospitalId.toString()}:${d.code}`, dept);
    }

    // 3. Seed All 9 PRD Roles (non-doctor accounts)
    const staffUsers = [
      { hospitalId: null, email: 'superadmin@medcorehms.local', role: 'SUPER_ADMIN', firstName: 'System', lastName: 'Admin' },
      { hospitalId: hospitalA._id, email: 'admin@metrohealth.local', role: 'HOSPITAL_ADMIN', firstName: 'Olivia', lastName: 'Grant' },
      { hospitalId: hospitalA._id, email: 'nurse@metrohealth.local', role: 'NURSE', firstName: 'Maya', lastName: 'Patel' },
      { hospitalId: hospitalA._id, email: 'reception@metrohealth.local', role: 'RECEPTIONIST', firstName: 'Lucas', lastName: 'Gray' },
      { hospitalId: hospitalA._id, email: 'lab@metrohealth.local', role: 'LAB_TECHNICIAN', firstName: 'Ethan', lastName: 'Kim' },
      { hospitalId: hospitalA._id, email: 'pharmacy@metrohealth.local', role: 'PHARMACIST', firstName: 'Priya', lastName: 'Nair' },
      { hospitalId: hospitalA._id, email: 'accounts@metrohealth.local', role: 'ACCOUNTANT', firstName: 'David', lastName: 'Ross' },
      { hospitalId: hospitalA._id, email: 'patient.demo@metrohealth.local', role: 'PATIENT', firstName: 'John', lastName: 'Doe' },
    ];

    let demoPatientUser: any = null;
    for (const u of staffUsers) {
      let user = await User.findOne({ email: u.email });
      if (!user) {
        user = await User.create({
          hospitalId: u.hospitalId,
          email: u.email,
          passwordHash,
          role: u.role,
          firstName: u.firstName,
          lastName: u.lastName,
          phone: '+1-555-0199',
          status: 'ACTIVE',
          isEmailVerified: true,
        });
        counts.usersCreated++;
      }
      if (u.email === 'patient.demo@metrohealth.local') demoPatientUser = user;
    }

    // 4. Seed 8 Doctors across specialisations and both hospitals
    const doctorSpecs = [
      { hospital: hospitalA, dept: 'CARD', email: 'dr.chen@metrohealth.local', first: 'Sarah', last: 'Chen', spec: 'Interventional Cardiology', lic: 'MD-MET-101', fee: 250 },
      { hospital: hospitalA, dept: 'PED', email: 'dr.kumar@metrohealth.local', first: 'Arjun', last: 'Kumar', spec: 'Pediatrics', lic: 'MD-MET-102', fee: 180 },
      { hospital: hospitalA, dept: 'NEUR', email: 'dr.adams@metrohealth.local', first: 'Rachel', last: 'Adams', spec: 'Neurology', lic: 'MD-MET-103', fee: 300 },
      { hospital: hospitalA, dept: 'ORTH', email: 'dr.miller@metrohealth.local', first: 'Daniel', last: 'Miller', spec: 'Orthopedics', lic: 'MD-MET-104', fee: 220 },
      { hospital: hospitalB, dept: 'CARD', email: 'dr.lopez@stjude.local', first: 'Elena', last: 'Lopez', spec: 'Electrophysiology', lic: 'MD-STJ-201', fee: 275 },
      { hospital: hospitalB, dept: 'GENM', email: 'dr.wong@stjude.local', first: 'Marcus', last: 'Wong', spec: 'Internal Medicine', lic: 'MD-STJ-202', fee: 150 },
      { hospital: hospitalB, dept: 'DERM', email: 'dr.singh@stjude.local', first: 'Neha', last: 'Singh', spec: 'Dermatology', lic: 'MD-STJ-203', fee: 200 },
      { hospital: hospitalB, dept: 'ONCO', email: 'dr.baker@stjude.local', first: 'Claire', last: 'Baker', spec: 'Medical Oncology', lic: 'MD-STJ-204', fee: 350 },
    ];

    const doctors: any[] = [];
    for (const d of doctorSpecs) {
      let user = await User.findOne({ email: d.email });
      if (!user) {
        user = await User.create({
          hospitalId: d.hospital._id,
          email: d.email,
          passwordHash,
          role: 'DOCTOR',
          firstName: d.first,
          lastName: d.last,
          phone: '+1-555-0150',
          status: 'ACTIVE',
          isEmailVerified: true,
        });
        counts.usersCreated++;
      }

      let profile = await DoctorProfile.findOne({ userId: user._id });
      if (!profile) {
        const dept = deptMap.get(`${d.hospital._id.toString()}:${d.dept}`);
        profile = await DoctorProfile.create({
          hospitalId: d.hospital._id,
          userId: user._id,
          departmentId: dept._id,
          licenseNumber: d.lic,
          specialization: d.spec,
          qualifications: ['MD'],
          experienceYears: 8,
          consultationFee: d.fee,
          isActive: true,
        });
        counts.doctorsCreated++;
      }
      doctors.push(profile);
    }

    // 5. Seed 30 Synthetic Patients across both hospitals (15 per hospital)
    const patients: any[] = [];
    for (let i = 1; i <= 30; i++) {
      const targetHospital = i <= 15 ? hospitalA : hospitalB;
      const mrn = `MRN-${String(1000 + i)}`;
      let patient = await PatientProfile.findOne({ hospitalId: targetHospital._id, mrn });
      if (!patient) {
        patient = await PatientProfile.create({
          hospitalId: targetHospital._id,
          userId: i === 1 && demoPatientUser ? demoPatientUser._id : null,
          mrn,
          firstName: i === 1 ? 'John' : `DemoFirst${i}`,
          lastName: i === 1 ? 'Doe' : `DemoLast${i}`,
          dateOfBirth: new Date(1975 + (i % 25), i % 12, (i % 28) + 1),
          gender: i % 2 === 0 ? 'FEMALE' : 'MALE',
          bloodGroup: i % 3 === 0 ? 'O+' : i % 3 === 1 ? 'A+' : 'B+',
          phone: `+1-555-${String(3000 + i)}`,
          email: `patient${i}.demo@example.com`,
          emergencyContact: {
            name: `Contact ${i}`,
            relationship: 'Family',
            phone: `+1-555-${String(4000 + i)}`,
          },
          address: {
            street: `${100 + i} Demo Street`,
            city: targetHospital.address.city,
            state: targetHospital.address.state,
            postalCode: targetHospital.address.postalCode,
            country: 'USA',
          },
        });
        counts.patientsCreated++;
      }
      patients.push(patient);
    }

    // 6. Seed 2 weeks of appointments (14 days x 2 appointments/day)
    const baseDay = new Date();
    baseDay.setHours(9, 0, 0, 0);
    baseDay.setDate(baseDay.getDate() - 10);

    for (let day = 0; day < 14; day++) {
      const doc = doctors[day % 4]; // Hospital A doctors
      const pat = patients[day % 15]; // Hospital A patients
      const startTime = new Date(baseDay.getTime() + day * 24 * 60 * 60 * 1000);
      const endTime = new Date(startTime.getTime() + 30 * 60 * 1000);

      const exists = await Appointment.findOne({
        hospitalId: hospitalA._id,
        doctorId: doc._id,
        startTime,
        isDeleted: false,
      });
      if (!exists) {
        const status = day < 9 ? 'COMPLETED' : day === 9 ? 'IN_PROGRESS' : 'CONFIRMED';
        await Appointment.create({
          hospitalId: hospitalA._id,
          patientId: pat._id,
          doctorId: doc._id,
          departmentId: doc.departmentId,
          startTime,
          endTime,
          status,
          type: day === 12 ? 'EMERGENCY' : 'REGULAR',
          reason: 'Synthetic demo consultation',
          isCancelled: false,
          isDeleted: false,
          statusHistory: [
            {
              status,
              changedBy: doc.userId,
              changedAt: new Date(),
              reason: 'Demo seed initialization',
            },
          ],
        });
        counts.appointmentsCreated++;
      }
    }

    logger.info('Demo seed completed successfully (credentials omitted from logs)', counts);
    return { success: true, counts };
  } catch (error) {
    logger.error('Error during database seed', { error: (error as Error).message });
    throw error;
  } finally {
    await disconnectDatabase();
  }
}

if (process.argv[1]?.endsWith('seed.ts')) {
  runSeed()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}
