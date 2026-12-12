# Chiziq Poyga: Render Web Service (multiplayer bilan)

Fayllar: `server.js` (sayt + multiplayer WebSocket `/ws`), `package.json`, `public/index.html`, `render.yaml`.

Render sozlamalari (Web Service):
- Runtime: Node
- Build Command: `echo ok`
- Start Command: `node server.js`
- Root Directory: bo'sh
- Health Check Path: `/healthz` (ixtiyoriy)

Multiplayer: bitta o'yinchi "Xona yaratish" bosadi, do'sti 4 xonali kodni kiritadi, host poygani boshlaydi.
Bepul tarifda server 15 daqiqa harakatsiz qolsa uxlaydi, birinchi ochilish ~50 soniya olishi mumkin.
Kunlik reyting, ghost va rasm saqlash (claude.ai funksiyalari) bu yerda ishlamaydi; rasm oddiy yuklab olinadi.

## v38: multiplayer xavfsizligi
- Xonalar serverda yaratiladi (6 xonali unikal kod), ochiq/yopiq, 2–8 o'yinchi, xona brauzeri.
- Host faqat server tayinlaydi; poyga sozlamasini (cfg) faqat host yubora oladi va server tekshiradi.
- Server poyga vaqtini o'lchaydi (ft), tezlik/teleport chegarasini tekshiradi, qoidabuzarni chiqaradi.
- Reconnect: 30 s ichida token bilan qaytish; host uzilsa 8 s dan keyin host migration.
- Env: `ALLOWED_ORIGINS` (vergul bilan, masalan `https://html-classic.itch.zone`), `MAXIP` (bir IP dan ulanish, default 10).
- Yomg'ir kuchi: Sozlamalar -> Ob-havo: Yomg'ir -> "Yomg'ir kuchi".

## v40: yangi rejimlar
- **Free Drive:** botlarsiz erkin haydash, maks tezlik, 0–100 km/h vaqti, masofa. Tanga yo'q.
- **Drift Challenge:** 90 s, drift ochkosi (tezlik × burchak × kombo ×1–8), to'qnashuvda zanjir uziladi, rekord saqlanadi, mukofot = ochko/12 (maks 3000 🪙).
- Tanlash: Trek ekrani -> "Rejim" tugmasi.

## v43 fizika
Uzatmalar + moment egri chizigi, uzatma almashtirish pauzasi, ABS, TC, shina harorati (Sozlamalar > Oyin: ABS, TC). Botlarga tasir qilmaydi.

## v44
Mashina sozlamasi (uzatma, suspenziya, tormoz, downforce) va profil: ism, XP/daraja, saqlashni eksport/import (Sozlamalar > Oyin).

## v45
Har mashinaga alohida FPP salon (rul, asboblar, dash uslubi). Drag rejimida aylana/orin qutilari yashirildi.
