# Meta WhatsApp Business Cloud API Setup Guide

## 1. Create Meta Business App & Add WhatsApp
1. Open https://developers.facebook.com/apps/ and click **Create App**.
2. Choose **Other → Business** (or **Connect with customers through WhatsApp**).
3. Enter App Name (e.g. `Sovilo Clinic WhatsApp`) and link your **Meta Business Portfolio**.
4. Inside the App Dashboard, add the **WhatsApp** product → open **WhatsApp → API Setup**.
5. Copy:
   - **`Phone number ID`** → `WHATSAPP_BUSINESS_PHONE_NUMBER_ID`
   - **`WhatsApp Business Account ID`** → `WHATSAPP_BUSINESS_ACCOUNT_ID`
6. Add & verify the clinic's official WhatsApp number (`+91 81779 55821`).

## 2. Generate a Permanent Access Token (Do Not Use 24h Test Token)
1. Open **Meta Business Settings → Users → System Users**.
2. Click **Add** → name it `sovilo-backend` → role **Admin**.
3. Click **Assign Assets** → assign your **WhatsApp App** and **WhatsApp Account** with Full Control.
4. Click **Generate New Token** → select your app → expiration **Never** → check:
   - `whatsapp_business_messaging`
   - `whatsapp_business_management`
5. Copy the generated token → paste into `WHATSAPP_ACCESS_TOKEN` in `server/.env`.

## 3. Configure Webhook (Delivery / Read / Failed Tracking)
In **Meta App Dashboard → WhatsApp → Configuration → Webhook**:
- **Callback URL**: `https://<YOUR_PUBLIC_BACKEND_DOMAIN>/api/webhooks/whatsapp`
- **Verify Token**: Exact value set in `WHATSAPP_WEBHOOK_VERIFY_TOKEN` in `server/.env`
- Subscribe to webhook field: **`messages`**
- *(Security)* Set `WHATSAPP_APP_SECRET` (from **App Settings → Basic → App secret**) so the backend validates Meta's `X-Hub-Signature-256` HMAC signature on every incoming webhook.

## 4. Exact Approved Message Templates
Create these **6 Utility templates** in **Meta WhatsApp Manager → Message Templates** (Language: `en`).
The `{{1}}`, `{{2}}`, ... order matches `server/index.js` and `server/services/schedulerService.js` **exactly**.
*(None of these templates expose patient health concerns.)*

### 1) `clinic_enquiry_alert` → `WHATSAPP_TEMPLATE_CLINIC_ALERT`
```text
Clinic Notification: New Patient Enquiry Received!
Patient: {{1}}
Contact: {{2}}
Email: {{3}}
Please check the clinic dashboard for the submitted details.
```

### 2) `patient_enquiry_ack` → `WHATSAPP_TEMPLATE_ENQUIRY_ACK`
```text
Hello {{1}}, thank you for contacting Sovilo Aesthetics, Baner. Your appointment enquiry has been received successfully. Please proceed to select your preferred consultation date and appointment mode.
```

### 3) `offline_appointment_confirmed` → `WHATSAPP_TEMPLATE_OFFLINE_TICKET`
```text
Hello {{1}}, your offline consultation at Sovilo Aesthetics, Baner is confirmed.
Date: {{2}}
Time: {{3}}
Appointment ID: {{4}}
Digital Ticket: {{5}}
```

### 4) `online_appointment_confirmed` → `WHATSAPP_TEMPLATE_ONLINE_CONFIRM`
```text
Hello {{1}}, your online consultation at Sovilo Aesthetics, Baner is confirmed.
Date: {{2}}
Time: {{3}}
Google Meet Link: {{4}}
A calendar invitation has also been sent to your email.
```

### 5) `appointment_reminder` → `WHATSAPP_TEMPLATE_REMINDER`
```text
Hello {{1}}, friendly reminder from Sovilo Aesthetics, Baner.
Your consultation is scheduled on {{2}} at {{3}} ({{4}}).
We look forward to seeing you.
```

### 6) `review_invitation` → `WHATSAPP_TEMPLATE_REVIEW_INVITE`
```text
Hello {{1}}, thank you for visiting Sovilo Aesthetics, Baner. We would value your honest feedback. Share your experience here: {{2}}
```

## 5. Paste Into `server/.env` & Restart Backend
```env
WHATSAPP_BUSINESS_PHONE_NUMBER_ID=
WHATSAPP_BUSINESS_ACCOUNT_ID=
WHATSAPP_ACCESS_TOKEN=
WHATSAPP_API_VERSION=v21.0
WHATSAPP_WEBHOOK_VERIFY_TOKEN=choose_a_long_random_string
WHATSAPP_APP_SECRET=
WHATSAPP_TEMPLATE_LANG=en
WHATSAPP_TEMPLATE_CLINIC_ALERT=clinic_enquiry_alert
WHATSAPP_TEMPLATE_ENQUIRY_ACK=patient_enquiry_ack
WHATSAPP_TEMPLATE_OFFLINE_TICKET=offline_appointment_confirmed
WHATSAPP_TEMPLATE_ONLINE_CONFIRM=online_appointment_confirmed
WHATSAPP_TEMPLATE_REMINDER=appointment_reminder
WHATSAPP_TEMPLATE_REVIEW_INVITE=review_invitation
```
Then restart the backend (`node server\index.js`) and check `GET http://localhost:8000/api/health` — `integrations.whatsapp.configured` will turn **`true`** (`"mode": "live"`).
