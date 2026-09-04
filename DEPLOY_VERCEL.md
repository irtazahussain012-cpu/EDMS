# EDMS ko Vercel pe deploy karna — step by step

Is project mein 3 changes kiye gaye hain taake Vercel (serverless) pe chal sake:

1. `server.js` — file storage ab local disk ke bajaye **Vercel Blob** use karta hai (jab `BLOB_READ_WRITE_TOKEN` set ho), aur DB initialization lazy/per-request ho gayi hai (serverless mein persistent "startup" nahi hota).
2. `api/index.js` — naya serverless entry point.
3. `vercel.json` — routing + `eng.traineddata` aur `public/` folder ko function bundle mein include karne ke liye config.

Local pe (`node server.js`) sab kuch pehle jaisa hi chalega — koi Blob token nahi hoga toh app khud-b-khud local `uploads/` folder use kar legi.

---

## Step 1 — Hosted MySQL banao (Railway)

Vercel database host nahi karta, isliye ek external MySQL chahiye. Railway free/cheap aur sabse aasan hai:

1. https://railway.app pe jao, GitHub se sign up karo.
2. **New Project → Provision MySQL**.
3. Database ban jaye toh us pe click karo → **Variables** tab → yahan se `MYSQLHOST`, `MYSQLPORT`, `MYSQLUSER`, `MYSQLPASSWORD`, `MYSQLDATABASE` copy karlo (yeh values baad mein Vercel env vars mein jayengi).
4. **Connect** tab se ek connection string bhi milega agar chahiye ho.

*(Alternative: Aiven.io ya PlanetScale bhi free MySQL dete hain — process same hai, bas variable names thora alag ho sakte hain.)*

### Database tables banao
`setup-database.sql` file is repo mein already maujood hai. Railway ke MySQL pe connect karke (Railway dashboard mein **Query** tab ya `mysql` CLI se) yeh file run kardo:

```bash
mysql -h <MYSQLHOST> -P <MYSQLPORT> -u <MYSQLUSER> -p<MYSQLPASSWORD> <MYSQLDATABASE> < setup-database.sql
```

(Agar `setup-database.sql` sirf schema hai aur seed data server khud daalta hai `initializeDatabase()` function se, toh yeh sirf tables banayega — pehli request pe app khud sample users/docs seed kar degi.)

---

## Step 2 — GitHub pe push karo

Vercel GitHub repo se deploy karta hai:

```bash
cd EDMS
git init   # agar already git repo nahi hai
git add .
git commit -m "Vercel-ready EDMS"
git branch -M main
git remote add origin <aapka-github-repo-url>
git push -u origin main
```

> `.env` aur `uploads/` ke andar ki real files `.gitignore` mein hain — woh push nahi hongi, jo sahi hai (secrets aur user data git mein nahi jate).

---

## Step 3 — Vercel project banao

1. https://vercel.com pe jao, GitHub se login karo.
2. **Add New → Project** → apna GitHub repo select karo → **Import**.
3. Framework preset: "Other" select ho jayega (auto-detect). Build settings default rehne do.
4. Deploy se pehle **Environment Variables** add karo (neeche di gayi list).
5. **Deploy** click karo.

### Environment Variables (Vercel dashboard → Project → Settings → Environment Variables)

| Key | Value |
|---|---|
| `DB_HOST` | Railway ka `MYSQLHOST` |
| `DB_PORT` | Railway ka `MYSQLPORT` (usually 3306, Railway ke liye alag bhi ho sakta) |
| `DB_USER` | Railway ka `MYSQLUSER` |
| `DB_PASSWORD` | Railway ka `MYSQLPASSWORD` |
| `DB_NAME` | Railway ka `MYSQLDATABASE` |

---

## Step 4 — Vercel Blob (file storage) enable karo

1. Vercel dashboard mein apne project ke andar **Storage** tab pe jao.
2. **Create Database → Blob** select karo, ek naam do, create karo.
3. Yeh Blob store apne aap project se **Connect** ho jayega aur `BLOB_READ_WRITE_TOKEN` environment variable khud add ho jayega — aapko manually kuch nahi karna.
4. Project ko **Redeploy** karo (Settings pe env var change hone ke baad ek redeploy chahiye hota hai taake naya token function mein pahunche).

Is ke baad har upload Vercel Blob pe jayega aur permanently persist karega (files already AES-256 encrypted hain app ke andar, isliye public Blob URL bhi safe hai).

---

## Step 5 — Test karo

Deploy hone ke baad Vercel aapko ek URL dega jaisे `https://your-project.vercel.app`. Wahan jaake:

- Login/signup try karo.
- Ek document upload karke check karo woh preview/download ho raha hai.
- OCR wala image upload karke dekho text extract ho raha hai (pehli baar thora slow hoga — cold start).

---

## Zaroori limitations (dhyan rakhna)

- **OCR (tesseract.js) serverless pe slow ho sakta hai**, khaaskar cold start pe (worker load hone mein time lagta hai). `vercel.json` mein `maxDuration: 60` set hai — agar aapka Vercel plan (Hobby) 10s/60s limit se timeout de raha hai, plan check karlo (Hobby plan pe max 60s milta hai, Pro pe zyada).
- **Vercel Blob free tier** ki storage/bandwidth limit hai — bohot zyada uploads/large files ho to paid tier chahiye hoga.
- MySQL connection pool har cold start pe naya connect karta hai — agar traffic zyada ho toh Railway ke connection limit se dhyan rakhna.
