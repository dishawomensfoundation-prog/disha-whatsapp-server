import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} from "@whiskeysockets/baileys";
import QRCode from "qrcode";
import pino from "pino";
import fs from "fs";
import path from "path";
import http from "http";

// നിങ്ങളുടെ Google Apps Script Web App URL ഇവിടെ പേസ്റ്റ് ചെയ്യുക
const GOOGLE_SHEET_URL = "https://script.google.com/macros/s/AKfycby_Cij0sIP2dGKf0vVoWDe0TWY8TviKiwDL0T7TJ5_XacYYlbL8j7JXfDWwUXrrDOPjqA/exec";

// 2.2 സെക്കൻഡ് ടൈപ്പിംഗ് ഇടവേളയ്ക്ക് ശേഷം മറുപടി അയക്കാൻ
const REPLY_DELAY_MS = 2200;

// അപേക്ഷകർക്ക് വായിക്കാനും ടൈപ്പ് ചെയ്യാനും 24 മണിക്കൂർ വരെ സമയം നൽകുന്നു
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

// അപേക്ഷകൾ മറ്റൊരു വാട്സ്ആപ്പ് നമ്പറിലേക്ക് കൂടി അയക്കണമെങ്കിൽ ഇവിടെ നൽകുക (ഉദാ: "916235609730")
const EXTRA_ADMIN_NUMBER = "";

let latestQR = "";
let isConnected = false;
let botOwnJid = "";
const userQueues = new Map();

const PORT = process.env.PORT || 3000;
http
  .createServer(async (req, res) => {
    if (isConnected) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`
        <html>
          <body style="font-family:sans-serif;text-align:center;padding:50px;background:#f0fdf4;">
            <h2 style="color:#16a34a;">✅ Disha Women's Foundation WhatsApp Bot കണക്ട് ആയി!</h2>
            <p>ബോട്ട് 24 മണിക്കൂറും സജീവമായി പ്രവർത്തിക്കുന്നുണ്ട്. ഇനി ഈ ടാബ് ക്ലോസ് ചെയ്യാം.</p>
          </body>
        </html>
      `);
      return;
    }

    if (latestQR) {
      try {
        const qrImage = await QRCode.toDataURL(latestQR, { width: 320, margin: 2 });
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`
          <html>
            <head><meta http-equiv="refresh" content="10"></head>
            <body style="font-family:sans-serif;text-align:center;padding:40px;background:#f8fafc;">
              <h2>📱 വാട്സ്ആപ്പ് കണക്ട് ചെയ്യുക</h2>
              <p>ഫോണിലെ <b>WhatsApp Business &gt; Linked Devices &gt; Link a Device</b> വഴി താഴെ കാണുന്ന QR കോഡ് സ്കാൻ ചെയ്യുക:</p>
              <div style="background:#fff;display:inline-block;padding:20px;border-radius:12px;box-shadow:0 4px 12px rgba(0,0,0,0.1);">
                <img src="${qrImage}" alt="WhatsApp QR Code" />
              </div>
              <p style="color:#64748b;font-size:13px;margin-top:15px;">(ഈ പേജ് ഓരോ 10 സെക്കൻഡിലും തനിയെ പുതുക്കപ്പെടും)</p>
            </body>
          </html>
        `);
        return;
      } catch (e) {}
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`
      <html>
        <head><meta http-equiv="refresh" content="5"></head>
        <body style="font-family:sans-serif;text-align:center;padding:50px;">
          <h3>⏳ QR കോഡ് തയ്യാറാകുന്നു... 5 സെക്കൻഡ് കാത്തിരിക്കുക.</h3>
        </body>
      </html>
    `);
  })
  .listen(PORT, () => {
    console.log(`Server listening on port ${PORT}`);
  });

const SESSIONS_FILE = "./sessions.json";
const APPLICATIONS_CSV = "./applications.csv";

const QUESTIONS = [
  "1️⃣ നിങ്ങളുടെ *പൂർണ്ണമായ പേര്* (Full Name) ടൈപ്പ് ചെയ്യുക:",
  "2️⃣ നിങ്ങളുടെ *വയസ്സ്* (Age) എത്രയാണ്?",
  "3️⃣ നിങ്ങളുടെ *സ്ഥലം* (Place) ടൈപ്പ് ചെയ്യുക:",
  "4️⃣ നിങ്ങളുടെ *പഞ്ചായത്ത് / മുനിസിപ്പാലിറ്റി* ഏതാണ്?",
  "5️⃣ നിങ്ങളുടെ *ജില്ല* (District) ഏതാണ്?",
  "6️⃣ നിങ്ങളുടെ *വിദ്യാഭ്യാസ യോഗ്യത* (Qualification) ടൈപ്പ് ചെയ്യുക:",
  "7️⃣ സാമൂഹിക പ്രവർത്തനത്തിലോ, ഫീൽഡ് വർക്കിലോ *മുൻപരിചയം* ഉണ്ടോ? _(ഉണ്ടെങ്കിൽ വിശദമാക്കുക, ഇല്ലെങ്കിൽ 'ഇല്ല' എന്ന് അയക്കുക)_:",
  "8️⃣ യാത്ര ചെയ്യാൻ സ്വന്തമായി *ടു വീലർ (Two-wheeler)* സൗകര്യമുണ്ടോ? _(ഉണ്ട് / ഇല്ല)_:",
  "9️⃣ നിങ്ങളുടെ *മൊബൈൽ നമ്പർ* ടൈപ്പ് ചെയ്യുക:",
  "10️⃣ വീടുകളും സ്ഥാപനങ്ങളും നേരിട്ട് സന്ദർശിച്ച് പൊതുജനങ്ങളുമായി ആശയവിനിമയം നടത്താൻ നിങ്ങൾ *സന്നദ്ധയാണോ?*\n_(അതെ / അല്ല)_:"
];

const FIELD_KEYS = [
  "name",
  "age",
  "place",
  "panchayat",
  "district",
  "qualification",
  "experience",
  "twoWheeler",
  "mobile",
  "willingness"
];

const MAIN_MENU = `🙏 *നമസ്കാരം*
🌸 *ദിശ വനിത ഫൗണ്ടേഷനിലേക്ക് (Disha Women's Foundation) സ്വാഗതം* 🌸
━━━━━━━━━━━━━━━━━━━━

താഴെ പറയുന്ന സേവനങ്ങൾക്കായി *1 മുതൽ 5 വരെയുള്ള നമ്പറുകൾ* മറുപടിയായി അയക്കുക: 👇

1️⃣ ഫീൽഡ് കോർഡിനേറ്റർ തസ്തികക്ക് അപേക്ഷിക്കുന്നതിന് *1* എന്ന് അയക്കുക ✍️

2️⃣ ഫീൽഡ് കോർഡിനേറ്റർ തസ്തികയെ കുറിച്ച് കൂടുതൽ അറിയുന്നതിന് *2* എന്ന് അയക്കുക 📋

3️⃣ ദിശ ഫൗണ്ടേഷനെ കുറിച്ച് കൂടുതൽ അറിയാൻ *3* എന്ന് അയക്കുക 🏛️

4️⃣ സംഭാവനകൾ നൽകാൻ *4* എന്ന് അയക്കുക 🤝

5️⃣ ദിശ ഫൗണ്ടേഷനുമായി ബന്ധപ്പെടാൻ *5* എന്ന് അയക്കുക 📞`;

const COORD_JOB_DETAILS = `📋 *ഫീൽഡ് കോർഡിനേറ്റർ - ഉത്തരവാദിത്വങ്ങളും വ്യവസ്ഥകളും*
━━━━━━━━━━━━━━━━━━━━

*ദിശ വനിത ഫൗണ്ടേഷന്റെ (Disha Women's Foundation) വനിതാ ഫീൽഡ് കോർഡിനേറ്റർമാർ ആയി നിയമിക്കപ്പെടുന്നവരുടെ പ്രധാന ഉത്തരവാദിത്വങ്ങളും, ഔദ്യോഗിക പദവിയും, സേവന-വേതന വ്യവസ്ഥകളും താഴെ പറയുന്നവയാണ്:*

1️⃣ *അർഹരായ ഗുണഭോക്താക്കളെ കണ്ടെത്തൽ (Field Survey)*
👉 നിയമിക്കപ്പെടുന്ന പ്രദേശങ്ങൾ കേന്ദ്രീകരിച്ച് സാമ്പത്തികമായി പിന്നോക്കം നിൽക്കുന്ന കുടുംബങ്ങൾ, കിടപ്പാടമില്ലാത്ത നിർദ്ധനരായ സ്ത്രീകൾ, തുടർപഠനത്തിന് സാമ്പത്തിക സഹായം ആവശ്യമുള്ള വിദ്യാർത്ഥിനികൾ എന്നിവരെ നേരിട്ട് കണ്ട് സർവ്വേ നടത്തുകയും, കൃത്യമായ വിവരങ്ങൾ ശേഖരിക്കുകയും ചെയ്യുക.

2️⃣ *ക്ഷേമ പദ്ധതികൾ അർഹരിലേക്ക് എത്തിക്കൽ (Welfare Distribution)*
👉 ദിശ ഫൗണ്ടേഷൻ നൽകുന്ന സ്വയംതൊഴിൽ സംരംഭ സഹായങ്ങൾ, വിദ്യാഭ്യാസ സ്കോളർഷിപ്പുകൾ, പഠനോപകരണ വിതരണം, ചികിത്സാ-അടിയന്തര സഹായങ്ങൾ, കിടപ്പാട നിർമ്മാണ സഹായങ്ങൾ എന്നിവ ശരിയായ ഗുണഭോക്താക്കളിലേക്ക് തന്നെയാണ് എത്തുന്നതെന്ന് ഉറപ്പുവരുത്തുകയും, പ്രാദേശിക തലത്തിൽ വിതരണത്തിന് നേതൃത്വം നൽകുകയും ചെയ്യുക.

3️⃣ *സ്വയംതൊഴിൽ പരിശീലന ഏകോപനം (Women Empowerment)*
👉 വീട്ടമ്മമാർക്കും യുവതികൾക്കും സ്വന്തമായി വരുമാനം കണ്ടെത്തുന്നതിനായി ദിശ സംഘടിപ്പിക്കുന്ന തൊഴിൽ പരിശീലന ക്ലാസുകളിലേക്ക് താല്പര്യമുള്ളവരെ കണ്ടെത്തി ചേർക്കുക. കൂടാതെ ചെറുകിട സംരംഭങ്ങൾ ആരംഭിക്കാൻ ആഗ്രഹിക്കുന്ന സ്ത്രീകൾക്ക് ദിശയുടെ സാമ്പത്തിക-സാങ്കേതിക പിന്തുണ ലഭിക്കുന്നതിനുള്ള മാർഗ്ഗനിർദ്ദേശം നൽകുക.

4️⃣ *പ്രാദേശിക ഫണ്ട് ശേഖരണം (Local Fundraising)*
👉 ദിശ ഫൗണ്ടേഷന്റെ ജീവകാരുണ്യ-ക്ഷേമ പ്രവർത്തനങ്ങൾ സുഗമമായി മുന്നോട്ട് കൊണ്ടുപോകുന്നതിനായി സ്വന്തം പ്രദേശത്തെ വീടുകൾ, വ്യാപാര സ്ഥാപനങ്ങൾ, സുമനസ്സുകൾ എന്നിവരെ നേരിട്ട് കണ്ട് ഔദ്യോഗിക രസീത് (Receipt) നൽകി സംഭാവനകൾ സമാഹരിക്കുക.

5️⃣ *റിപ്പോർട്ടിംഗും ഓഫീസ് ഏകോപനവും (Reporting)*
👉 ഓരോ ദിവസത്തെയും ഫീൽഡ് സന്ദർശനങ്ങളുടെ വിവരങ്ങൾ, ഗുണഭോക്താക്കളുടെ അപേക്ഷകൾ, ഫണ്ട് ശേഖരണ കണക്കുകൾ എന്നിവ കൃത്യമായി റിപ്പോർട്ട് ചെയ്യുക.

━━━━━━━━━━━━━━━━━━━━
✨ *സേവന വ്യവസ്ഥകളും ആനുകൂല്യങ്ങളും* ✨

💰 *മാന്യമായ പ്രതിമാസ വേതനം:* നിലവിലുള്ള നിയമങ്ങൾക്കും, ചട്ടങ്ങൾക്കും വിധേയമായി മാന്യമായ പ്രതിമാസ വേതനം (Monthly Salary) കൃത്യമായി നൽകുന്നതാണ്. ഇതിനുപുറമെ പ്രവർത്തന മികവിനനുസരിച്ച് ആകർഷകമായ ഇൻസെന്റീവുകളും ലഭിക്കും.

🆔 *ഔദ്യോഗിക പദവിയും തിരിച്ചറിയൽ രേഖയും:*
ദിശ ഫൗണ്ടേഷൻ കോർഡിനേറ്റർ ആയി പ്രവർത്തിക്കുന്നതിനാവശ്യമായ നിയമന ഉത്തരവും (Appointment Order), ഔദ്യോഗിക തിരിച്ചറിയൽ കാർഡും (ID Card) നൽകുന്നതാണ്.

🛵 _(കുറിപ്പ്: സ്വന്തമായി ടൂവീലർ ഉള്ളവർക്ക് ഫീൽഡ് വർക്ക് കൂടുതൽ എളുപ്പമായിരിക്കും)_

━━━━━━━━━━━━━━━━━━━━
✍️ *അപേക്ഷിക്കാൻ താല്പര്യമുണ്ടെങ്കിൽ 1 എന്ന് മറുപടി അയക്കുക.*
🏠 പ്രധാന മെനുവിലേക്ക് മടങ്ങാൻ *0* അയക്കുക.`;

const ABOUT_US = `🏛️ *ദിശ വനിത ഫൗണ്ടേഷൻ (Disha Women's Foundation)*
തൃശ്ശൂർ ജില്ലയിലെ കുന്നംകുളം ആസ്ഥാനമായി പ്രവർത്തിക്കുന്ന സാമൂഹിക-ജീവകാരുണ്യ പ്രസ്ഥാനം.

👉 *Reg. No:* 141/IV/26 (Kunnamkulam SRO)
━━━━━━━━━━━━━━━━━━━━

📩 സ്ത്രീ ശാക്തീകരണം, സാമൂഹിക ക്ഷേമ പ്രവർത്തനങ്ങൾ, സ്വയംതൊഴിൽ പരിശീലനം എന്നിവ ലക്ഷ്യമാക്കി കുന്നംകുളം ആസ്ഥാനമായി പ്രവർത്തിക്കുന്ന, രജിസ്റ്റർ ചെയ്ത സാമൂഹിക-ജീവകാരുണ്യ പ്രസ്ഥാനമാണ് *ദിശ വനിത ഫൗണ്ടേഷൻ*.

✨ *ദിശ ഫൗണ്ടേഷന്റെ പ്രധാന ലക്ഷ്യങ്ങൾ:*

👉 വീട്ടമ്മമാർക്കും, യുവതികൾക്കും സ്വന്തമായി വരുമാനം കണ്ടെത്താനുള്ള തൊഴിൽ പരിശീലനങ്ങൾ സംഘടിപ്പിക്കുക.
👉 സ്ത്രീകൾക്ക് ചെറുകിട സംരംഭങ്ങൾ ആരംഭിക്കുന്നതിനുള്ള സാമ്പത്തിക പിന്തുണ നൽകുക.
👉 സാമ്പത്തികമായി പിന്നോക്കം നിൽക്കുന്ന വിദ്യാർത്ഥിനികൾക്കുള്ള സ്കോളർഷിപ്പുകൾ, പഠനോപകരണ വിതരണം, തുടർപഠന സഹായം.
👉 കിടപ്പാടമില്ലാത്ത നിർദ്ധനരായ സ്ത്രീകൾക്ക് സുരക്ഷിതമായ താമസസൗകര്യം ഒരുക്കുന്നതിനുള്ള സഹായങ്ങളും അടിയന്തര ക്ഷേമ പ്രവർത്തനങ്ങളും.
👉 *പ്രാദേശിക പ്രവർത്തന ശൃംഖല:* ഓരോ പഞ്ചായത്തിലും, മുനിസിപ്പാലിറ്റിയിലും വനിതാ കോർഡിനേറ്റർമാരുടെ നേതൃത്വത്തിൽ അർഹരായവരെ നേരിട്ട് കണ്ടെത്തി സഹായം എത്തിക്കുന്ന പ്രവർത്തന രീതി.

━━━━━━━━━━━━━━━━━━━━
🏠 പ്രധാന മെനുവിലേക്ക് മടങ്ങാൻ *0* അയക്കുക.`;

const DONATION = `🤝 *ദിശ വനിത ഫൗണ്ടേഷൻ - സംഭാവനകൾ (Donate)*
━━━━━━━━━━━━━━━━━━━━

നിങ്ങളുടെ ചെറിയ സഹായങ്ങൾ പോലും അർഹരായ നിരവധി കുടുംബങ്ങൾക്ക് വലിയ കൈത്താങ്ങാകും. സംഭാവനകൾ നൽകുന്നതുമായി ബന്ധപ്പെട്ട കൂടുതൽ വിവരങ്ങൾക്ക് ദിശ ഫൗണ്ടേഷൻ ഓഫീസുമായി ബന്ധപ്പെടുക:

📞 *ഫോൺ:* 6235609730
💬 *വാട്സാപ്പ്:* 9495590407

━━━━━━━━━━━━━━━━━━━━
🏠 പ്രധാന മെനുവിലേക്ക് മടങ്ങാൻ *0* അയക്കുക.`;

const CONTACT_US = `📞 *ദിശ ഫൗണ്ടേഷനുമായി ബന്ധപ്പെടാൻ (Contact Us)*
━━━━━━━━━━━━━━━━━━━━

🏛️ *ദിശ വനിത ഫൗണ്ടേഷൻ (Disha Women's Foundation)*
📋 *Reg. No:* 141/IV/26 (Kunnamkulam SRO)

📍 *വിലാസം:* പട്ടാമ്പി റോഡ്, കുന്നംകുളം, തൃശ്ശൂർ ജില്ല
📱 *മൊബൈൽ:* 6235609730
💬 *വാട്സാപ്പ്:* 9495590407

━━━━━━━━━━━━━━━━━━━━
🏠 പ്രധാന മെനുവിലേക്ക് മടങ്ങാൻ *0* അയക്കുക.`;

function findIntroVideo() {
  const candidates = ["./video_1.mp4", "./intro.mp4"];
  for (const file of candidates) {
    const fullPath = path.resolve(file);
    if (fs.existsSync(fullPath)) {
      return fullPath;
    }
  }
  return null;
}

function loadSessions() {
  try {
    if (fs.existsSync(SESSIONS_FILE)) {
      return JSON.parse(fs.readFileSync(SESSIONS_FILE, "utf8"));
    }
  } catch (e) {}
  return {};
}

function saveAllSessions(sessions) {
  try {
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(sessions, null, 2), "utf8");
  } catch (e) {}
}

function getSession(sender) {
  const sessions = loadSessions();
  const s = sessions[sender];
  if (s && Date.now() - s.updatedAt < SESSION_TTL_MS) {
    return s;
  }
  return null;
}

function saveSession(sender, obj) {
  const sessions = loadSessions();
  obj.updatedAt = Date.now();
  sessions[sender] = obj;
  saveAllSessions(sessions);
}

function clearSession(sender) {
  const sessions = loadSessions();
  delete sessions[sender];
  saveAllSessions(sessions);
}

function saveApplicationToCSV(sender, data) {
  try {
    const header =
      "\uFEFFDate,WhatsApp_ID,Name,Age,Place,Panchayat,District,Qualification,Experience,TwoWheeler,Mobile,Willingness\n";
    if (!fs.existsSync(APPLICATIONS_CSV)) {
      fs.writeFileSync(APPLICATIONS_CSV, header, "utf8");
    }
    const esc = (val) => `"${String(val || "").replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
    const row =
      [
        new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
        sender.replace("@s.whatsapp.net", ""),
        data.name,
        data.age,
        data.place,
        data.panchayat,
        data.district,
        data.qualification,
        data.experience,
        data.twoWheeler,
        data.mobile,
        data.willingness
      ]
        .map(esc)
        .join(",") + "\n";

    fs.appendFileSync(APPLICATIONS_CSV, row, "utf8");
  } catch (e) {
    console.error("CSV Save Error:", e.message);
  }
}

async function saveApplicationToGoogleSheet(sender, d) {
  const sheetUrl = process.env.GOOGLE_SHEET_URL || GOOGLE_SHEET_URL;
  if (!sheetUrl || !sheetUrl.startsWith("https://script.google.com/")) {
    return;
  }

  const submittedTime = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  const senderNumber = sender.replace("@s.whatsapp.net", "").replace("@lid", "");

  try {
    const response = await fetch(sheetUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        date: submittedTime,
        whatsappId: senderNumber,
        name: d.name,
        age: d.age,
        place: d.place,
        panchayat: d.panchayat,
        district: d.district,
        qualification: d.qualification,
        experience: d.experience,
        twoWheeler: d.twoWheeler,
        mobile: d.mobile,
        willingness: d.willingness
      }),
      redirect: "follow"
    });
    console.log("Google Sheet Status:", response.status);
  } catch (e) {
    console.error("Google Sheet Save Error:", e.message);
  }
}

async function forwardApplicationToAdmin(sock, sender, d) {
  const submittedTime = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  const senderNumber = sender.replace("@s.whatsapp.net", "").replace("@lid", "");

  const adminReport = `📥 *പുതിയ കോർഡിനേറ്റർ അപേക്ഷ ലഭിച്ചു!*
━━━━━━━━━━━━━━━━━━━━
🕒 *സമയം:* ${submittedTime}
💬 *വാട്സ്ആപ്പ് ID:* +${senderNumber}

👤 *പേര്:* ${d.name}
🎂 *വയസ്സ്:* ${d.age}
📍 *സ്ഥലം:* ${d.place}
🏛️ *പഞ്ചായത്ത്/മുനിസിപ്പാലിറ്റി:* ${d.panchayat}
🗺️ *ജില്ല:* ${d.district}
🎓 *യോഗ്യത:* ${d.qualification}
💼 *മുൻപരിചയം:* ${d.experience}
🛵 *ടു വീലർ:* ${d.twoWheeler}
📱 *മൊബൈൽ:* ${d.mobile}
🤝 *ഫീൽഡ് സന്ദർശന സന്നദ്ധത:* ${d.willingness}
━━━━━━━━━━━━━━━━━━━━`;

  try {
    if (botOwnJid) {
      await sock.sendMessage(botOwnJid, { text: adminReport });
    }
    if (EXTRA_ADMIN_NUMBER && EXTRA_ADMIN_NUMBER.trim()) {
      const cleanAdmin = EXTRA_ADMIN_NUMBER.replace(/[^0-9]/g, "") + "@s.whatsapp.net";
      if (cleanAdmin !== botOwnJid) {
        await sock.sendMessage(cleanAdmin, { text: adminReport });
      }
    }
  } catch (e) {
    console.error("Admin Forward Error:", e.message);
  }
}

function normalizeMessage(str) {
  return String(str || "")
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, "")
    .replace(/([0-9])\uFE0F?\u20E3/g, "$1")
    .trim();
}

async function sendReply(sock, jid, text) {
  try {
    await sock.presenceSubscribe(jid);
    await sock.sendPresenceUpdate("composing", jid);
    await new Promise((r) => setTimeout(r, REPLY_DELAY_MS));
    await sock.sendPresenceUpdate("paused", jid);
  } catch (e) {
    await new Promise((r) => setTimeout(r, REPLY_DELAY_MS));
  }
  await sock.sendMessage(jid, { text });
}

async function sendVideoReply(sock, jid, text) {
  try {
    await sock.presenceSubscribe(jid);
    await sock.sendPresenceUpdate("composing", jid);
    await new Promise((r) => setTimeout(r, REPLY_DELAY_MS));
    await sock.sendPresenceUpdate("paused", jid);
  } catch (e) {
    await new Promise((r) => setTimeout(r, REPLY_DELAY_MS));
  }

  const videoPath = findIntroVideo();
  if (videoPath) {
    try {
      const videoBuffer = fs.readFileSync(videoPath);
      if (text.length <= 1000) {
        await sock.sendMessage(jid, {
          video: videoBuffer,
          caption: text,
          mimetype: "video/mp4"
        });
        return;
      } else {
        await sock.sendMessage(jid, {
          video: videoBuffer,
          mimetype: "video/mp4"
        });
      }
    } catch (err) {
      console.error("Video Send Error:", err.message);
    }
  }

  await sock.sendMessage(jid, { text });
}

async function handleIncomingText(sock, sender, rawText) {
  const session = getSession(sender);
  const message = normalizeMessage(rawText);

  if (!message) {
    if (session && session.stage === "applying") {
      await sendReply(
        sock,
        sender,
        `⚠️ ദയവായി നിങ്ങളുടെ മറുപടി *ടൈപ്പ് ചെയ്ത്* അയക്കുക:\n\n${QUESTIONS[session.step]}\n\n_(പ്രധാന മെനുവിലേക്ക് മടങ്ങാൻ *0* അയക്കുക)_`
      );
    }
    return;
  }

  const lowerMsg = message.toLowerCase();

  if (["0", "menu", "cancel", "stop", "റദ്ദാക്കുക"].includes(lowerMsg)) {
    saveSession(sender, { stage: "main" });
    await sendVideoReply(sock, sender, MAIN_MENU);
    return;
  }

  if (session && session.stage === "applying") {
    const currentStep = session.step;
    session.data[FIELD_KEYS[currentStep]] = message;
    session.step += 1;

    if (session.step < QUESTIONS.length) {
      saveSession(sender, session);
      await sendReply(sock, sender, QUESTIONS[session.step]);
      return;
    }

    const d = session.data;
    clearSession(sender);
    saveApplicationToCSV(sender, d);

    const successMsg = `✅ *നന്ദി ${d.name}, നിങ്ങളുടെ അപേക്ഷ വിജയകരമായി സമർപ്പിച്ചു കഴിഞ്ഞു!*
━━━━━━━━━━━━━━━━━━━━
നിങ്ങളുടെ കോർഡിനേറ്റർ അപേക്ഷ ദിശ വനിത ഫൗണ്ടേഷനിൽ ലഭിച്ചിട്ടുണ്ട്. വിവരങ്ങൾ പരിശോധിച്ച ശേഷം ദിശ ഫൗണ്ടേഷൻ ടീം നിങ്ങളെ ബന്ധപ്പെടുന്നതാണ്.

📋 *സമർപ്പിച്ച വിവരങ്ങൾ:*
👤 *പേര്:* ${d.name}
🎂 *വയസ്സ്:* ${d.age}
📍 *സ്ഥലം:* ${d.place}
🏛️ *പഞ്ചായത്ത്/മുനിസിപ്പാലിറ്റി:* ${d.panchayat}
🗺️ *ജില്ല:* ${d.district}
🎓 *യോഗ്യത:* ${d.qualification}
💼 *മുൻപരിചയം:* ${d.experience}
🛵 *ടു വീലർ:* ${d.twoWheeler}
📱 *മൊബൈൽ:* ${d.mobile}
🤝 *ഫീൽഡ് സന്ദർശന സന്നദ്ധത:* ${d.willingness}

━━━━━━━━━━━━━━━━━━━━
🏠 പ്രധാന മെനുവിലേക്ക് മടങ്ങാൻ *0* അയക്കുക.`;

    await sendReply(sock, sender, successMsg);
    await Promise.all([
      forwardApplicationToAdmin(sock, sender, d),
      saveApplicationToGoogleSheet(sender, d)
    ]);
    return;
  }

  if (["hi", "hello", "start", "ഹായ്"].includes(lowerMsg)) {
    saveSession(sender, { stage: "main" });
    await sendVideoReply(sock, sender, MAIN_MENU);
    return;
  }

  if (message === "1") {
    saveSession(sender, { stage: "applying", step: 0, data: {} });
    const introReg = `✍️ *വനിതാ കോർഡിനേറ്റർ - അപേക്ഷാ ഫോം*
━━━━━━━━━━━━━━━━━━━━
ഉത്തരവാദിത്വബോധത്തോടെ പ്രവർത്തിക്കാൻ താല്പര്യമുള്ള, കുറഞ്ഞത് *SSLC* എങ്കിലും വിദ്യാഭ്യാസ യോഗ്യതയുള്ള വനിതകൾക്ക് അപേക്ഷിക്കാം.

📌 *ശ്രദ്ധിക്കുക:*
അപേക്ഷ പൂർത്തിയാക്കുന്നതിനായി ആകെ *10 വിവരങ്ങൾ* മാത്രമേ നൽകേണ്ടതുള്ളു. ഓരോ ചോദ്യവും വരുന്നതിനനുസരിച്ച് കൃത്യമായ മറുപടി ടൈപ്പ് ചെയ്ത് അയക്കുക.

_(അപേക്ഷ റദ്ദാക്കാൻ എപ്പോൾ വേണമെങ്കിലും *0* അയക്കുക)_
━━━━━━━━━━━━━━━━━━━━

${QUESTIONS[0]}`;
    await sendReply(sock, sender, introReg);
    return;
  }

  if (message === "2") {
    saveSession(sender, { stage: "main" });
    await sendReply(sock, sender, COORD_JOB_DETAILS);
    return;
  }

  if (message === "3") {
    saveSession(sender, { stage: "main" });
    await sendReply(sock, sender, ABOUT_US);
    return;
  }

  if (message === "4") {
    saveSession(sender, { stage: "main" });
    await sendReply(sock, sender, DONATION);
    return;
  }

  if (message === "5") {
    saveSession(sender, { stage: "main" });
    await sendReply(sock, sender, CONTACT_US);
    return;
  }

  saveSession(sender, { stage: "main" });
  await sendVideoReply(sock, sender, MAIN_MENU);
}

function enqueueMessage(sock, jid, text) {
  const prev = userQueues.get(jid) || Promise.resolve();
  const next = prev
    .then(() => handleIncomingText(sock, jid, text))
    .catch((err) => console.error("Queue Error:", err.message));
  userQueues.set(jid, next);
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState("./auth_info");

  let version;
  try {
    const latest = await fetchLatestBaileysVersion();
    version = latest.version;
  } catch (e) {}

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger: pino({ level: "silent" }),
    browser: ["Disha Bot", "Chrome", "1.0.0"]
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      latestQR = qr;
      isConnected = false;
      console.log("📱 പുതിയ QR കോഡ് തയ്യാറായി! ബ്രൗസറിൽ നിങ്ങളുടെ Render ലിങ്ക് തുറന്ന് സ്കാൻ ചെയ്യുക.");
    }

    if (connection === "close") {
      isConnected = false;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      console.log("Connection closed. Reconnecting:", shouldReconnect);
      if (shouldReconnect) {
        setTimeout(startBot, 3000);
      } else {
        latestQR = "";
        console.log("Logged out! Render-ൽ Manual Deploy > Clear build cache & deploy നൽകുക.");
      }
    } else if (connection === "open") {
      latestQR = "";
      isConnected = true;
      if (sock.user && sock.user.id) {
        botOwnJid = sock.user.id.split(":")[0] + "@s.whatsapp.net";
      }
      const videoFound = findIntroVideo();
      console.log(`✅ Disha Bot കണക്ട് ആയി! (Video status: ${videoFound ? "Ready" : "Not found"})`);
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;

        const jid = msg.key.remoteJid;
        if (!jid || jid.endsWith("@g.us") || jid === "status@broadcast" || jid.endsWith("@newsletter")) {
          continue;
        }

        const msgTimestamp = Number(msg.messageTimestamp || 0);
        if (msgTimestamp && Date.now() / 1000 - msgTimestamp > 120) {
          continue;
        }

        const m = msg.message;
        const text =
          m.conversation ||
          m.extendedTextMessage?.text ||
          m.imageMessage?.caption ||
          m.videoMessage?.caption ||
          m.buttonsResponseMessage?.selectedButtonId ||
          m.listResponseMessage?.singleSelectReply?.selectedRowId ||
          "";

        enqueueMessage(sock, jid, text);
      } catch (err) {
        console.error("Message Error:", err.message);
      }
    }
  });
}

startBot();
