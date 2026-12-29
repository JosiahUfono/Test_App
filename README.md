# UTME Test Prep

Past questions, timed mock tests and revision notes for UTME candidates. It is a web app that installs on Android from Chrome ("Add to Home screen") and works offline once questions are saved.

## Run it

Needs Node.js 22.13 or newer. There is nothing to install.

```
cp .env.example .env
npm start          # http://localhost:3000
npm test
```

## Add past questions

The bundled questions are **original practice questions, not real JAMB papers**. They appear as "Practice 1" and "Practice 2" in the year picker.

1. Fill a spreadsheet laid out like `docs/questions-template.csv` and save it as CSV (UTF-8). One file may hold many subjects and years.
2. Run `npm run import -- yourfile.csv`. Mistakes are listed by row and nothing is saved from a file that has any.
3. Restart the server. Each year appears in the picker, newest first.

Importing a year again replaces it. Put diagrams in `public/images/` and give their address (such as `/images/physics-2020-1.png`) in the `image` column. Notes are in `content/notes.json`.

## Settings (`.env`)

| Setting | Meaning |
| --- | --- |
| `PAYWALL` | `off` opens every subject. `on` leaves only the first two English papers free. |
| `PRICE_NAIRA` | One-time price for English and three other subjects. |
| `PAYSTACK_SECRET_KEY` | Turns on real payments. Set the Paystack webhook to `<APP_URL>/api/pay/webhook`. |
| `DEMO_PAYMENTS` | `1` pretends every payment succeeds. For local trials only. |
| `APP_URL` | Public address. It must be `https://` when live, or phones will not install the app or work offline. |
| `ABOUT_*` | Name and contacts shown in the About box. |

Accounts and payments are stored in `data/app.db` (SQLite). Back it up. If a user forgets a password, run `npm run reset-password -- <username>`.

## Layout

- `server/`: accounts, payments, question access
- `public/`: the app
- `content/`: questions and notes
- `scripts/`: CSV import and password reset

## Original design notes

The screen design is in `Jamb App UI.png`.

the first activity goes to four buttons. The notes option is open to all users, the take test.view questions option goes to a subject menu. Clicking any subject prompts a year picker alert dialog box.The user picks a year and the questions load.
if it's for take mock test after picking the year, the User arrives at another activity with with a "Your time starts in 3, 2, 1 Now!" and then loads the test activity with the timer. The show results toggle button on the menu  bar is hidden while the count down timer replaces it. At the time gets to five minutes to turn red. As it gets to one minut it starts blinking as it counts down.

View questions with answers
You touch a toggle button to 
toggle between show/hide 
answers.Users answers are 
the shown and recorded woth the radio button
while the show answers toggle are little green 
boxes shown by the correct option.


Have two years English test domiciled in the free app.
 TWO OPTIONS:
Its either the we have two yeasr english only accessible from sqlite only

OR

All english assessible from firebase db. Every questions activity queries a 15 questions and there respective radio group. Merit here is the benefits from ads. Demerit her is the constant quesring of firebase db and the incurred cost.

Accounts need to be created to track payments. 
User can see a  subject. Its not a free subject he'll see prompt to sign up. On registration hell be asked to tick three other sujects he desires, English ticked by default and can't be unchecked. After selecting at most four subjects, he's redirected to complete payment and start downloading the modudules. A prompt indicating the size of the required phone space is stipulated. Hopefully the app checks the phone for space left and compares it to the file size. If phone size is less it prompts user telling em there isn't enough space on phoe for the content is stipulated.

Usrname and Email. Username is used to loggin. email is used to retrive username.

Seek ways to implement payments. Paystack, Google pay, Visa, Quickteller or payment
BUILD THE PREMIUM APP. Add restrictions later.
Paystack integration. Google pay or physical bank payment.
