/** Supplied in both languages so clients can display the notice without composing their own. */
export const gateNotRunning = {
  sv: 'Grindvakten är inte igång. Filer genomsöks inte efter personuppgifter innan de läggs in.',
  en: 'The gatekeeper is not running. Files are not scanned for personal data before they are added.',
};

export const driveUnsupported = {
  sv: 'Den här typen av enhet stöds inte. Välj en mapp på datorns egen disk.',
  en: "This kind of drive is not supported. Choose a folder on the computer's own disk.",
};
export const courseDestinationRefused = {
  sv: 'Välj en befintlig kurs under kurser och en mapp i den. Länkar och kursens egna mappar på kursens översta nivå, som _system, method, context och manifesto (metod, kontext och manifest i tidigare skapade kurser), får inte användas för eget arbete. Ingen ändring utfördes.',
  en: 'Choose an existing course under kurser and a folder inside it. Links and the course’s own reserved folders at its top level, such as _system, method, context and manifesto (metod, kontext and manifest in courses set up earlier), cannot be used for own work. No change was made.',
};
export const courseRenamed = {
  sv: 'Kursmappens namn stämmer inte längre med kursen som sattes upp. Mappen kan ha döpts om för hand. Inget har ändrats av den här begäran. Återställ kursmappens ursprungliga namn, eller sätt upp en ny kurs och kopiera över dina dokument dit.',
  en: 'The course folder name no longer matches the course that was set up. The folder may have been renamed by hand. This request has changed nothing. Restore the original course folder name, or set up a new course and copy your documents there.',
};
export const ownWorkMissingTexts = {
  sv: 'Texten hittades inte i den valda mappen. Den kan ha flyttats eller tagits bort. Titta i din studiemapp och be AI:n välja kursen och mappen där texten finns nu innan du försöker igen.',
  en: 'The text was not found in the selected folder. It may have been moved or deleted. Look in your study folder and ask the AI to select the course and folder where the text is now before trying again.',
};
export const courseFolderNameInvalid = {
  sv: 'Välj ett mappnamn med högst 255 byte i UTF-8, utan /, \\, :, styrtecken, formateringstecken eller reserverade systemnamn och utan inledande punkt, understreck eller ~. Namnet får inte se ut som en tillfällig sparfil. Inget har ändrats.',
  en: 'Choose one folder name of at most 255 UTF-8 bytes, without /, \\, :, control or format characters or reserved system names, and without a leading dot, underscore or ~. The name must not look like a temporary save file. Nothing has changed.',
};
export const courseFolderRequestInvalid = {
  sv: 'Uppgifterna för den nya mappen är ogiltiga. Inget har ändrats. Be AI:n kontrollera kursen, den befintliga mappen och det nya mappnamnet och försöka igen.',
  en: 'The details for the new folder are invalid. Nothing has changed. Ask the AI to check the course, the existing folder and the new folder name and try again.',
};
export const courseFolderNameUnavailable = {
  sv: 'Det finns redan en fil eller mapp med det namnet. Ingen mapp skapades. Välj ett annat namn.',
  en: 'A file or folder already has that name. No folder was created. Choose another name.',
};
export const courseFolderKindInvalid = {
  sv: 'Den valda typen är inte en av kursens typer. Inget skapades.',
  en: 'The chosen kind is not one of the course kinds. Nothing was created.',
};
export const courseFolderKindUnrecorded = {
  sv: 'Mappen har skapats och kan användas, men det gick inte att bekräfta att typen registrerades.',
  en: 'The folder was created and can be used, but its kind could not be confirmed as recorded.',
};
export const courseFolderMissing = {
  sv: 'Mappen hittades inte. Den skapas inte igen när samma åtgärd upprepas. Kontrollera kursmappen innan du väljer att skapa en ny mapp.',
  en: 'The folder was not found. Repeating the same operation does not recreate it. Check the course folder before choosing to create a new folder.',
};
export const courseFolderOutcomeUnknown = {
  sv: 'Det går inte att bekräfta om mappen skapades. Kontrollera kursmappen innan du väljer att skapa en ny mapp.',
  en: 'It is not possible to confirm whether the folder was created. Check the course folder before choosing to create a new folder.',
};
export const courseFolderJournalFull = {
  sv: 'Listan över skapade kursmappar är full efter 1 000 poster. Ingen ny mapp skapades. Sätt upp en ny studiemapp och kopiera över dina filer för att fortsätta där. Radera inte sparposter för hand.',
  en: 'The record of created course folders is full after 1,000 entries. No new folder was created. Set up a new study folder and copy your files over to continue there. Do not delete save records by hand.',
};
export const courseFolderCreated = (name: string, course: string) => ({
  sv: `Mappen ${name} har skapats i ${course}.`, en: `The folder ${name} was created in ${course}.`,
});
export const courseFolderDescription = {
  sv: 'Skapa en mapp när du har valt att skapa den. Välj en kurs, en befintlig mapp i kursen och ett namn för den nya mappen. Om svaret saknas, kontrollera kursmappen innan du försöker igen.',
  en: 'Create a folder when you have chosen to create it. Choose a course, an existing folder inside it and a name for the new folder. If the reply is missing, check the course folder before trying again.',
};
export const courseListFolder = (folder: string) => ({
  sv: `Listan visar sparade texter direkt i ${folder}, utan undermappar. Be AI:n visa kursens mappar och filer för att hitta texter i andra mappar och sedan lista den mapp du väljer.`,
  en: `This list shows saved texts directly in ${folder}, without its subfolders. Ask the AI to show the course’s folders and files to find texts in other folders, then list the folder you choose.`,
});

export const pythonNotFound = {
  sv: 'Sparandet kräver Python 3 på den här datorn, och det hittades inte. Inget har sparats. Installera Python 3 från python.org och starta om Sekundanten, så går det att spara. Läsa och arbeta i chatten går bra under tiden.',
  en: 'Saving needs Python 3 on this computer, and it was not found. Nothing has been saved. Install Python 3 from python.org and restart Sekundanten to save. Reading and working in the chat still work meanwhile.',
};
export const pythonStartingSlowly = {
  sv: 'Python startar långsamt och hann inte svara. Inget har sparats. Behåll texten i chatten och försök igen.',
  en: 'Python is starting slowly and did not answer in time. Nothing has been saved. Keep the text in the chat. Try again.',
};

export const savingUnavailable = {
  sv: 'Inget har sparats och det går inte att spara just nu.',
  en: 'Nothing has been saved and saving is unavailable just now.',
};

export const heldFolderUnavailable = {
  sv: 'Datorn kan inte komma åt mappen säkert nog för att bekräfta en sparning. Behåll texten i chatten och kontrollera filen. Be den som satte upp Sekundanten kontrollera datorns filåtkomst och starta om tjänsten.',
  en: 'The computer cannot access the folder safely enough to confirm a save. Keep the text in the chat and check the file. Ask the person who set up Sekundanten to check the computer’s file access and restart the service.',
};

export const invalidSaveIdentifier = {
  sv: 'Sparningens uppgifter är ogiltiga. Inget har ändrats. Be AI:n rätta uppgifterna och försöka igen. Behåll texten tills sparningen har bekräftats.',
  en: 'The save details are invalid. Nothing has changed. Ask the AI to correct the details and try again. Keep the text until the save has been confirmed.',
};

export const boxConnectionNotice = {
  sv: 'Den här anslutningen är skrivskyddad. Du kan läsa studiemappen här. För att spara eller sätta upp en mapp behöver du en lokal anslutning i din AI-klient.',
  en: 'This connection is read-only. You can read the study folder here. To save or set up a folder, use a local connection in your AI client.',
};

export const completePublicationUnavailable = {
  sv: 'Den här enheten stöder inte att hela filer görs tillgängliga säkert utan att ersätta andra filer. Texten har inte sparats. Behåll texten i chatten och välj en annan mapp på en enhet som stöder detta sparande.',
  en: 'This drive does not support making complete files available safely without replacing other files. The text has not been saved. Keep the text in the chat and choose another folder on a drive that supports this saving method.',
};

export const newTextSavingUnavailable = {
  sv: 'Din studiemapp är skapad och kan läsas, men den här enheten stöder inte att nya texter sparas säkert här. Välj en annan mapp på en enhet som stöder sparandet. Behåll texten i chatten under tiden.',
  en: 'Your study folder has been created and can be read, but this drive does not support saving new texts safely here. Choose another folder on a drive that supports saving. Keep the text in the chat meanwhile.',
};

export const newTextSavingUnchecked = {
  sv: 'Din studiemapp är skapad, men det gick inte att kontrollera att nya texter kan sparas här. Behåll texten i chatten. Be den som satte upp anslutningen kontrollera mappen, eller välj en annan mapp.',
  en: 'Your study folder has been created, but saving new texts here could not be checked. Keep the text in the chat. Ask the person who set up the connection to check the folder, or choose another folder.',
};

export const workspaceFolderEmpty = {
  sv: 'Mappen är tom.',
  en: 'This folder is empty.',
};

const unavailableRead: PersonTexts = { sv: "Det går inte att läsa det du valde just nu. Den här läsningen ändrar inga filer. Kontrollera att filen eller mappen finns och försök igen.", en: "What you selected cannot be read just now. This read changes no files. Check that the file or folder exists and try again." };

/** Fixed read refusals, supplied in both languages in replies and describe. */
export const workspaceReadTexts = {
  READ_UNAVAILABLE: unavailableRead,
  DRIVE_UNSUPPORTED: driveUnsupported,
  NOT_FOUND: { sv: 'Ingen tillgänglig post hittades.', en: 'No admitted entry was found.' },
  NOT_A_FILE: { sv: 'Det du valde är inte en fil.', en: 'What you selected is not a file.' },
  NOT_A_FOLDER: { sv: 'Det du valde är inte en mapp. Välj en mapp och försök igen.', en: 'What you selected is not a folder. Choose a folder and try again.' },
  TOO_LARGE: { sv: 'Filen är för stor för att läsas på en gång. Be AI:n läsa en del i taget, högst 1 MiB.', en: 'The file is too large to read at once. Ask the AI to read one part at a time, at most 1 MiB.' },
  BAD_CURSOR: { sv: 'Sidmarkören är ogiltig för den här listan.', en: 'The cursor is not valid for this listing.' },
  BAD_RANGE: { sv: 'Intervallet måste ligga inom filen och innehålla högst 1 MiB.', en: 'The range must lie within the file and contain at most 1 MiB.' },
  INVALID_INPUT: { sv: 'Begäran gick inte att läsa. Inget har ändrats.', en: 'The request could not be read. Nothing has changed.' },
};

/** Windows state configuration refusals are fixed and never include the selected path. */
export const stateDirectoryAppData = {
  sv: 'Sekundanten kan inte lagra sina inställningar i den valda Windows-mappen. Inget har ändrats. Be den som satte upp anslutningen välja en annan inställningsmapp och starta om Sekundanten.',
  en: 'Sekundanten cannot store its settings in the selected Windows folder. Nothing has changed. Ask the person who set up the connection to choose another settings folder and restart Sekundanten.',
};

export const stateDirectorySettingsInvalid = {
  sv: 'Sekundantens inställningsmapp i Windows kan inte kontrolleras. Inget har ändrats. Be den som satte upp anslutningen kontrollera mappinställningarna och starta om Sekundanten.',
  en: 'Sekundanten’s settings folder on Windows cannot be checked. Nothing has changed. Ask the person who set up the connection to check the folder settings and restart Sekundanten.',
};

export const noStudyFolder = { sv: 'Ingen studiemapp är ansluten.', en: 'No study folder is connected.' };

export const workspaceNotSetUp = {
  sv: 'Din studiemapp har inte satts upp ännu. Sätt upp den i din AI-app.',
  en: 'Your study folder is not set up yet. Set it up in your AI app.',
};

export const savedFileText = (name?: string) => name === undefined ? { sv: 'Sparat.', en: 'Saved.' }
  : { sv: `Sparat: ${name}.`, en: `Saved: ${name}.` };

export const unsupportedFormat = {
  sv: 'Den här filen sparades inte. Text (vanlig text, Markdown, CSV, TSV, HTML, JSON, XML och YAML), PDF och bilder (PNG, JPEG, GIF och SVG) stöds. Filen kan i stället sparas oförändrad utan att tolkas, om du vill.',
  en: 'This file was not saved. Text (plain text, Markdown, CSV, TSV, HTML, JSON, XML and YAML), PDF and images (PNG, JPEG, GIF and SVG) are accepted. The file can instead be saved unchanged without being interpreted, if you want to.',
};

export const confirmationTimeout = {
  sv: 'Bekräftelsen hann inte komma fram. Ingen ändring utfördes i det här steget. Försök igen när du vill.',
  en: 'The confirmation did not arrive in time. No change was made in this step. Try again whenever you like.',
};
export const confirmationCancelled = {
  sv: 'Bekräftelsen avbröts. Ingen ändring utfördes i det här steget. Försök igen när du vill.',
  en: 'The confirmation was cancelled. No change was made in this step. Try again whenever you like.',
};
export const initialisationBusy = {
  sv: 'En annan mappinställning pågår. Ingen ändring utfördes i det här steget. Försök igen när den är klar.',
  en: 'Another folder set-up is in progress. No change was made in this step. Try again when it has finished.',
};

export const workspaceResumeQuestion = {
  sv: 'Installationen av studiemappen avbröts. Ska Sekundanten slutföra den? Inget annat i mappen ändras.',
  en: 'Setting up the study folder was interrupted. Should Sekundanten finish it? Nothing else in the folder changes.',
};

export const incompleteWorkspaceSetup = {
  sv: 'Studiemappen är inte färdig. Sekundanten har inte tagit bort den eller reparerat installationen. Sekundanten fortsätter inte installationen där. Välj en annan plats för en ny studiemapp; du får bekräfta den innan den skapas. Om du har en annan studiemapp som redan är färdig kan du be Sekundanten ansluta den i stället.',
  en: 'The study folder is incomplete. Sekundanten has not removed it or repaired the installation. Sekundanten will not continue the installation there. Choose a different location for a new study folder; you will be asked to confirm it before it is created. If you have another study folder that is already complete, ask Sekundanten to connect it instead.',
};


/** The same storage facts reach describe and the start text. */
export const stateFolderNotice = {
  sv: `Sekundanten har en separat inställningsmapp på datorn. Dina studiefiler ligger i den studiemapp du har valt. ${process.platform === 'win32' ? '' : 'Standardinställningen använder inte den gamla inställningsmappen. Ingenting läses eller flyttas därifrån. '}Teknisk diagnostik lagras separat från studiemappen.`,
  en: `Sekundanten has a separate settings folder on the computer. Your study files stay in your chosen study folder. ${process.platform === 'win32' ? '' : 'The default does not use the former settings folder. Nothing is read or moved from it. '}Technical diagnostics are stored separately from the study folder.`,
};

/** Fixed local storage facts, presented by SEK rather than the shared set-up component. */
export const courseSavingNotice = {
  sv: 'I den här versionen kan Sekundanten inte spara i kursens mappar context eller manifesto (kontext och manifest i tidigare skapade kurser). Om du vill kan AI:n spara kursfakta som en egen text, till exempel i kursens mapp notes (anteckningar i tidigare skapade kurser), eller så klistrar du själv in dem i context eller manifesto (kontext och manifest i tidigare skapade kurser).',
  en: 'In this version, Sekundanten cannot save into a course’s context or manifesto folders (kontext and manifest in courses set up earlier). If you want, the AI can save course details as a text of your own, for example in the course’s notes folder (anteckningar in courses set up earlier), or you can paste them into context or manifesto (kontext and manifest in courses set up earlier) yourself.',
};
export const courseReadyTexts = (name: string, state: 'created' | 'existing') => ({
  sv: (state === 'created' ? `Kursen ${name} är skapad. ` : `Kursen ${name} finns redan. `) + courseSavingNotice.sv,
  en: (state === 'created' ? `The course ${name} has been created. ` : `The course ${name} already exists. `) + courseSavingNotice.en,
});
export const wordImportNotice = {
  sv: 'Word-filer (.docx) kan sparas oförändrade som application/octet-stream. Sekundanten kan inte läsa innehållet här.',
  en: 'Word files (.docx) can be saved unchanged as application/octet-stream. Sekundanten cannot read their contents here.',
};
export const loggedToolUse = { sv: 'vilka verktyg som används och när', en: 'which tools are used and when' };
export const workspaceLoggingNotice = {
  sv: `I studiemappens _system/logs loggar Sekundanten ${loggedToolUse.sv}. Kursens sparningar, ändringar och nya mappar loggas i kursens _system/logs. Vid lyckad läsning av en fil eller en namngiven mapp loggas sökvägen i arbetsytan. Vid avslag eller fel loggas inget filnamn; loggarna innehåller aldrig det du skriver, men filnamn kan finnas där: skriv inte elevers namn i filnamn.`,
  en: `In the study folder’s _system/logs, Sekundanten logs ${loggedToolUse.en}. Course saves, changes and new folders are logged in that course’s _system/logs. Successful reads of files or named folders log the workspace-relative path. Refusals and errors log no file name; logs never hold what you write, but they may hold file names: do not put pupils’ names in file names.`,
};

export const unresolvedOperation = {
  sv: 'Filen har ändrats eller namnet är upptaget. Inget mer har sparats. Vill du spara den igen under ett nytt namn?',
  en: 'The file has changed or the name is taken. Nothing more has been saved. Would you like to save it again under a new name?',
};

export const importBusy = {
  sv: 'En annan import är inte klar. Ingen fil har sparats i det här steget. Nya importer väntar tills den är klar, i högst sju dagar.',
  en: 'Another import is unresolved. No file has been saved in this step. New imports are held until it clears, for at most seven days.',
};

export const importNotReadable = {
  sv: 'Filen har sparats, men Sekundanten kan ännu inte läsa innehållet som text.',
  en: 'The file has been saved, but Sekundanten cannot yet read its contents as text.',
};
export const workspaceScopeRequired = {
  sv: 'Be AI:n läsa eller lista din anslutna studiemapp.',
  en: 'Ask the AI to read or list your connected study folder.',
};

export const unreadableOperation = {
  sv: 'En sparpost kan inte läsas. Det går inte att bekräfta uppgifterna om den tidigare sparningen.',
  en: 'A save record cannot be read. The details of the earlier save cannot be confirmed.',
};

/** A lookup cannot establish whether the earlier save reached its file. */
export const unreadableOperationLookup = (texts: typeof unreadableOperation) => ({
  sv: texts.sv + ' Det går inte att avgöra om den tidigare sparningen blev klar. Leta efter filen i studiemappen.',
  en: texts.en + ' It is not possible to tell whether the earlier save completed. Look for the file in your study folder.',
});

export const olderStudyFolder = {
  sv: 'Den här studiemappen skapades av en äldre version. Inga filer har ändrats. Du kan sätta upp en ny studiemapp och kopiera över dina filer.',
  en: 'This study folder was made by an older version. No files were changed. You can set up a new study folder and copy your files over.',
};

export const olderStudyFolderLoggingNotice = {
  sv: 'Inga nya rader om anrop eller levererat metodstöd skrivs i den äldre studiemappen. Metodstödet och läsning av filer är fortfarande tillgängliga.',
  en: 'No new call or method-delivery log entries are written in the older study folder. Method support and file reading remain available.',
};

export const olderStudyFolderDataLocationText = {
  sv: `Arbetsytans filer finns kvar i den anslutna studiemappen där Sekundanten körs. ${olderStudyFolderLoggingNotice.sv} Teknisk diagnostik lagras separat från studiemappen. Filer som hämtas i chatten lämnas till AI-klienten; klienten och modellleverantören ansvarar för sin egen lagring.`,
  en: `Workspace files stay in the connected study folder where Sekundanten runs. ${olderStudyFolderLoggingNotice.en} Technical diagnostics are stored separately from the study folder. Files retrieved in the chat are passed to the AI client; the client and model provider handle their own retention.`,
};

export const olderStudyFolderProposal = (question: typeof olderStudyFolder) => ({
  sv: olderStudyFolder.sv + ' ' + question.sv,
  en: olderStudyFolder.en + ' ' + question.en,
});

export const saveOutcomeUnknown = {
  sv: 'Det går inte att bekräfta vad som hände vid sparningen.',
  en: 'The outcome of the save cannot be confirmed.',
};

export const saveNameUnavailable = {
  sv: 'Texten kan inte sparas med det här filnamnet i den anslutna mappen.',
  en: 'The text cannot be saved with this file name in the connected folder.',
};

export const needsConfirmation = {
  sv: 'Du har inte bekräftat det här steget ännu. Inget har ändrats.',
  en: 'You have not confirmed this step yet. Nothing has changed.',
};

export const releaseMismatch = {
  sv: 'Begärans utgåva stämmer inte med den som körs. Inget gjordes. Hämta metodstödet igen.',
  en: 'The release in the request does not match the one running. Nothing was done. Fetch the method support again.',
};

export const unknownMethod = {
  sv: 'Det här metodstödet finns inte i den här utgåvan.',
  en: 'This method support is not in this release.',
};

/** A host decline does not establish that a person saw or answered its question. */
export const hostConfirmationUnanswered = {
  sv: 'Inget ja kom fram genom appen. Du kan svara direkt i samtalet om du vill fortsätta. Inget ändras utan ditt ja.',
  en: 'No yes came through the app. You can answer directly in the conversation if you want to continue. Nothing changes without your yes.',
};

export const methodWorkspaceRequired = {
  sv: 'Sekundanten behöver en mapp först. Anslut eller skapa den innan du använder metodstödet. Inget har ändrats.',
  en: 'Sekundanten needs a folder first. Connect or create it before using the method support. Nothing has changed.',
};

export const setupDeclinedTexts = {
  workspace: { sv: 'Steget avböjdes. Ingen arbetsyta skapades eller anslöts i det här steget. Du kan be Sekundanten försöka igen.', en: 'The step was declined. No workspace was created or connected in this step. You can ask Sekundanten to try again.' },
  context: { sv: 'Steget avböjdes. Inga nya dokument skapades i Min riktning. Du kan be Sekundanten försöka igen.', en: 'The step was declined. No new documents were created in My direction. You can ask Sekundanten to try again.' },
  course: { sv: 'Steget avböjdes. Ingen kurs skapades. Du kan be Sekundanten försöka igen.', en: 'The step was declined. No course was created. You can ask Sekundanten to try again.' },
  upgrade: { sv: 'Steget avböjdes. Ingen uppgradering utfördes. Du kan be Sekundanten försöka igen.', en: 'The step was declined. No upgrade was carried out. You can ask Sekundanten to try again.' },
};

export const courseConfirmationTexts: Record<string, { sv: string; en: string }> = {
  NEEDS_CONFIRMATION: { sv: 'Ett uttryckligt ja krävs innan kursen skapas.', en: 'An explicit yes is required before the course is created.' },
  CONFIRMATION_TOKEN_REQUIRED: { sv: 'Ett uttryckligt ja från personen krävs. Ingen ändring utfördes.', en: 'An explicit yes from the person is required. No change was made.' },
  CONFIRMATION_INVALID: { sv: 'Bekräftelsen är ogiltig eller redan använd. Ingen ändring utfördes.', en: 'The confirmation is invalid or already used. No change was made.' },
  DECLINED: setupDeclinedTexts.course,
};

export const courseOutcomeUnknown = {
  sv: 'Kursens tillstånd kunde inte fastställas. Det går inte att bekräfta vad som skapats. Kontrollera kursens mapp innan du försöker igen.',
  en: 'The course state could not be determined. What was created cannot be confirmed. Check the course folder before trying again.',
};
export const courseTemplateMissing = (name: string) => ({
  sv: `Mallen ${name} saknas eller är inte tillgänglig. Ingen ändring utfördes. Be den som satte upp Sekundanten kontrollera mallen innan du försöker igen.`,
  en: `The template ${name} is missing or unavailable. No change was made. Ask the person who set up Sekundanten to check the template before trying again.`,
});

export const duplicateIdentity = {
  sv: 'Två eller fler filer har samma identitet. Inget är förlorat. Behåll en av filerna eller ta bort kopian innan du fortsätter.',
  en: 'Two or more files have the same identity. Nothing is lost. Keep one of the files, or remove the copy, before continuing.',
};

export const damagedOwnWork = {
  sv: 'En eller flera filer kan inte läsas som sparade texter. Filerna finns kvar och har inte ändrats. Öppna de markerade filerna i en textredigerare och kontrollera uppgifterna i början. Behåll texten medan du rättar filen.',
  en: 'One or more files cannot be read as saved texts. The files remain and have not been changed. Open the marked files in a text editor and check the information at the start. Keep the text while you repair the file.',
};

export const editNotSaved = {
  sv: 'Den här ändringen har inte sparats. Din fil har inte skrivits över. Läs filen igen innan du väljer att spara på nytt.',
  en: 'This edit was not saved. Your file has not been overwritten. Read the file again before choosing to save again.',
};
export const editUnresolved = {
  sv: 'Det går inte att avgöra om den tidigare ändringen sparades. Ingen ny ändring har sparats. Be AI:n kontrollera det tidigare försöket och läsa filen igen. Du kan välja att spara texten i ett nytt dokument; den befintliga filen lämnas kvar.',
  en: 'It is not known whether the earlier edit was saved. No new edit has been saved. Ask the AI to check the earlier attempt and read the file again. You can choose to save the text in a new document; the existing file is kept.',
};

export const editConflict = {
  sv: 'Någon annan har ändrat filen. Inget av din ändring har sparats. Läs filen igen.',
  en: 'Someone else has changed the file. Nothing from your edit has been saved. Read the file again.',
};

export const invalidLineEndings = {
  sv: 'Textens radbrytningar kan inte användas. Använd LF, eller enbart CRLF för ett dokument som redan har CRLF. Blanda inte radbrytningarna och använd inte ensam vagnretur (CR). Inget har sparats.',
  en: 'The text has unsupported line breaks. Use LF, or uniform CRLF for a document that already uses CRLF. Do not mix line breaks or use a lone carriage return (CR). Nothing has been saved.',
};

export type PersonTexts = { sv: string; en: string };
export const partStatementDescription: PersonTexts = {
  sv: 'stated är vad AI:n uppfattar från samtalet om vem som har skrivit texten. Det är inte ett bevis. Använd unknown vid osäkerhet och ställ ingen extra fråga.',
  en: 'stated is what the AI understands from the conversation about who wrote the text. It is not proof. Use unknown if unsure and do not ask an extra question.',
};
export const morePartsDescription: PersonTexts = {
  sv: 'När texten har delar av olika skribenter, ge den första som text och de efterföljande som moreParts; en text av en skribent är en text; använd unknown vid osäkerhet och ställ ingen extra fråga. Ge högst 99 efterföljande delar. stated får bara vara learner, ai, source, mixed eller unknown. Ge högst 20 källanteckningar per del, med 1 till 500 tecken vardera utan radbrytningar eller styrtecken.',
  en: 'When the text has parts by different writers, give the first as text and the following runs as moreParts; a text by one writer stays one text; use unknown if unsure and do not ask an extra question. Supply at most 99 following parts. stated must be learner, ai, source, mixed or unknown. Supply at most 20 source notes per part, with 1 to 500 characters each and no line breaks or control characters.',
};
export const invalidPartStatement: PersonTexts = {
  sv: 'Inget har sparats. AI:n kan ha angett vem som skrev en textdel på ett sätt som Sekundanten inte tar emot, eller lämnat textdelar eller källor i fel form. Behåll texten i chatten och be AI:n försöka spara den igen.',
  en: 'Nothing has been saved. The AI may have described who wrote a text part in a way Sekundanten does not accept, or supplied text parts or sources in the wrong form. Keep the text in the chat and ask the AI to try saving it again.',
};
export const olderOwnWork: PersonTexts = { sv: "Den här texten sparades i en äldre version av Sekundanten. Du kan läsa den, men den kan inte ändras här. Vill du arbeta vidare, be AI:n spara den som en ny text; den gamla filen ligger kvar oförändrad.", en: "This text was saved in an older version of Sekundanten. You can read it, but it cannot be changed here. To continue working on it, ask the AI to save it as a new text; the old file stays as it is." };
const invalidDocument: PersonTexts = { sv: "Dokumentets struktur kan inte läsas eller ändras säkert. Inget har skrivits av den här begäran. Behåll texten i chatten och kontrollera filen innan du sparar igen.", en: "The document structure cannot be read or changed safely. This request has written nothing. Keep the text in the chat and check the file before saving again." };
const invalidEdit: PersonTexts = { sv: "Uppgifterna för ändringen kan inte användas. Inget har skrivits av den här begäran. Läs dokumentet igen och välj en ändring som kan sparas.", en: "The edit details cannot be used. This request has written nothing. Read the document again and choose an edit that can be saved." };
const invalidSettings: PersonTexts = { sv: "Inställningarna kan inte användas. Den här begäran ändrar inga filer. Kontrollera inställningarna i AI-klienten och starta om Sekundanten.", en: "The settings cannot be used. This request changes no files. Check the settings in the AI client and restart Sekundanten." };
const unsafeLocation: PersonTexts = { sv: "Filen eller mappen kan inte verifieras säkert. Det går inte att bekräfta sparningen härifrån. Behåll texten i chatten och kontrollera filen och studiemappen innan du försöker igen.", en: "The file or folder cannot be verified safely. The save cannot be confirmed from here. Keep the text in the chat and check the file and study folder before trying again." };
const notPermitted: PersonTexts = { sv: "Den här begäran får inte ändra filen. Inget har skrivits. Läs filen och spara din text i ett nytt eget dokument om du vill.", en: "This request is not allowed to change the file. Nothing has been written. Read the file and save your text in a new document of your own if you want to." };
const writerBusy: PersonTexts = process.platform === 'win32' ? { sv: "Studiemappen är upptagen just nu, av en annan sparning eller ett program som läser filerna. Den här begäran har inte sparat något. Vänta en stund och försök igen.", en: "The study folder is busy just now, with another save or a program reading its files. This request has saved nothing. Wait a moment and try again." } : {
  sv: "Studiemappen är upptagen just nu av en annan sparning. Den här begäran har inte sparat något. Vänta en stund och försök igen.",
  en: "The study folder is busy just now with another save. This request has saved nothing. Wait a moment and try again.",
};
const storageUnavailable: PersonTexts = { sv: "Det går inte att bekräfta en sparning just nu. Kontrollera filen i studiemappen innan du sparar igen. Behåll texten i chatten under tiden.", en: "A save cannot be confirmed just now. Check the file in your study folder before saving again. Keep the text in the chat meanwhile." };
const differentOperation: PersonTexts = { sv: "Det här id:t har redan använts för en annan sparning. Inget nytt har skrivits. Behåll det tidigare id:t för att kontrollera den sparningen; använd ett nytt id för ett nytt sparbeslut.", en: "This id has already been used for a different save. Nothing new has been written. Keep the earlier id to check that save; use a new id for a new decision to save." };
const oversizedDocument: PersonTexts = { sv: "Texten är större än gränsen på 256 KiB för ett eget dokument. Inget har sparats. Dela upp texten i mindre dokument och spara dem var för sig.", en: "The text exceeds the 256 KiB limit for a document of your own. Nothing has been saved. Split the text into smaller documents and save them separately." };
const oversizedRequest: PersonTexts = { sv: "Begäran är för stor för att sparas i ett steg. Inget har skrivits av den här begäran. Spara mindre delar var för sig.", en: "The request is too large to save in one step. This request has written nothing. Save smaller parts separately." };

export const usageLoggingStopIncomplete = { sv: 'Användningsloggningen har stoppats för dig. Sekundanten kunde inte bekräfta att alla tidigare rader tagits bort. Tidigare rader tas bort vid nästa tillfälle. Be administratören om hjälp vid behov.', en: 'Usage logging about you has stopped. Sekundanten could not confirm removal of all earlier lines. Earlier lines will be removed at the next opportunity. Ask the administrator for help if needed.' };
export const usageChoiceUnavailable = { sv: 'Det går inte att ändra användningsloggningen i den här anslutningen. Be administratören kontrollera inställningarna.', en: 'Usage logging cannot be changed on this connection. Ask the administrator to check its settings.' };
export const usageChoiceExpired = { sv: 'Valet är inte längre giltigt. Läs den aktuella beskrivningen och välj där.', en: 'This choice is no longer valid. Read the current description and choose there.' };
export const usageAlreadyStopped = { sv: 'Användningsloggningen har stoppats för dig.', en: 'Usage logging about you is stopped.' };

/** Every fixed refusal uses this table; a more specific supplied text always takes precedence. */
export const refusalTexts: Record<string, PersonTexts> = {
  DEVELOPER_MODE_EXPERIMENT: { sv: 'Utvecklarläge kan inte användas med ett experiment. Starta utan utvecklarläge eller utan experiment.', en: 'Developer mode cannot be used with an experiment. Start without developer mode or without the experiment.' },
  INVALID_DEVELOPER_MODE: { sv: 'Inställningen för utvecklarläge är ogiltig. Välj true eller false och starta om Sekundanten.', en: 'The developer mode setting is invalid. Choose true or false and restart Sekundanten.' },
  USAGE_REMOVAL_UNCONFIRMED: usageLoggingStopIncomplete,
  USAGE_LOG_STOPPED: usageAlreadyStopped,
  USAGE_UNAVAILABLE: usageChoiceUnavailable,
  USAGE_CHOICE_EXPIRED: usageChoiceExpired,
  DECLINED: { sv: "Steget avböjdes. Ingen ändring utfördes. Du kan be Sekundanten försöka igen.", en: "The step was declined. No change was made. You can ask Sekundanten to try again." },
  ALIAS_REFUSED: invalidDocument,
  AMBIGUOUS_PATCH: invalidDocument,
  BAD_CURSOR: workspaceReadTexts.BAD_CURSOR,
  BAD_RANGE: workspaceReadTexts.BAD_RANGE,
  BUNDLE_NOT_READY: invalidSettings,
  BUNDLE_READ_FAILED: invalidSettings,
  BUNDLE_REQUIRED: invalidSettings,
  BUSY: writerBusy,
  CONFLICT: editConflict,
  COURSE_DESTINATION_REFUSED: courseDestinationRefused,
  COURSE_RENAMED: courseRenamed,
  COURSE_FOLDER_NAME_INVALID: courseFolderNameInvalid,
  CONTENT_MISMATCH: unavailableRead,
  COURSE_NAME_INVALID: { sv: "Kursens namn kan inte användas som mappnamn. Inget har ändrats. Välj ett namn på högst 64 tecken utan kolon, snedstreck och tecknen < > \" | ? *, som inte börjar med punkt, understreck, tilde eller mellanslag, inte slutar med punkt eller mellanslag och inte är ett namn som Windows reserverar, som NUL, eller ett av studiemappens egna namn, på svenska eller engelska, som mallar eller inbox. Ett namn med emoji kan bli för långt fast det ser kortare ut. Försök sedan igen.", en: "The course name cannot be used as a folder name. Nothing has changed. Choose a name of at most 64 characters without a colon, a slash or the characters < > \" | ? *, that does not start with a full stop, an underscore, a tilde or a space, does not end with a full stop or a space, and is not a name Windows reserves, such as NUL, or one of the study folder's own names, in Swedish or English, such as mallar or inbox. A name with emoji can be too long even when it looks shorter. Then try again." },
  COURSE_FOLDER_TAKEN: { sv: 'Det finns redan en mapp med det namnet som inte är en färdig kurs. Inget har ändrats. Välj ett annat kursnamn.', en: 'A folder with that name already exists and is not a completed course. Nothing has changed. Choose another course name.' },
  CONFIRMATION_TOKEN_REQUIRED: courseConfirmationTexts.CONFIRMATION_TOKEN_REQUIRED!,
  CONFIRMATION_INVALID: courseConfirmationTexts.CONFIRMATION_INVALID!,
  CREATE_UNSUPPORTED: notPermitted,
  DIAGNOSTICS_REQUIRED: invalidSettings,
  DOCUMENT_TOO_LARGE: oversizedDocument,
  DRIVE_UNSUPPORTED: driveUnsupported,
  DUPLICATE_IDENTITY: duplicateIdentity,
  DUPLICATE_KEY: invalidDocument,
  EMPTY_CHANGE: invalidEdit,
  EXPERIMENT_REQUIRED: invalidSettings,
  FILE_OPEN: { sv: "Ett annat program håller filen öppen. Det går inte att bekräfta sparningen härifrån. Stäng filen där och kontrollera den innan du sparar igen.", en: "Another program has the file open. The save cannot be confirmed from here. Close the file there and check it before saving again." },
  FORBIDDEN: notPermitted,
  FRONTMATTER_MISSING: invalidDocument,
  FRONTMATTER_UNCLOSED: invalidDocument,
  IDENTITY_CHANGED: invalidDocument,
  IMMUTABLE_RESULT_CHANGED: invalidDocument,
  INCOMPATIBLE_OPTIONS: invalidSettings,
  INTERNAL_ERROR: unavailableRead,
  INCOMPLETE_PUBLICATION: storageUnavailable,
  INVALID_ACTOR: invalidSettings,
  INVALID_BLOCK: invalidDocument,
  INVALID_PART_STATEMENT: invalidPartStatement,
  INVALID_BLOCK_TEXT: { sv: "Texten innehåller äldre markeringar från en kopierad Sekundanten-fil. Inget har sparats. Skicka själva texten utan markeringarna.", en: "The text contains older markers from a copied Sekundanten file. Nothing has been saved. Send the text itself without the markers." },
  BODY_FRONTMATTER_REFUSED: { sv: "Texten börjar med ett eget rubrikblock mellan rader med ---. Inget har sparats. Skriv de uppgifterna som vanliga rader i texten i stället.", en: "The text starts with its own header block between lines containing ---. Nothing has been saved. Write those details as ordinary lines in the text instead." },
  INVALID_CATALOGUE: invalidSettings,
  INVALID_DEPENDENCY: invalidSettings,
  INVALID_EXPERIMENT: invalidSettings,
  INVALID_FILE: invalidSettings,
  INVALID_INPUT: workspaceReadTexts.INVALID_INPUT,
  INVALID_LINE_ENDINGS: invalidLineEndings,
  INVALID_MANIFEST: invalidSettings,
  INVALID_MODE: invalidSettings,
  INVALID_OPERATION_ID: invalidSaveIdentifier,
  INVALID_PROPERTIES: invalidEdit,
  INVALID_PROPERTY_KEY: invalidEdit,
  INVALID_PROPERTY_VALUE: invalidEdit,
  INVALID_TEST_FAULT: invalidSettings,
  INVALID_TEXT: invalidSettings,
  INVALID_UTF8: invalidDocument,
  IO_ERROR: storageUnavailable,
  JOURNAL_CAPACITY: { sv: "Sparjournalen är full: högst 1 000 poster och 32 MiB får plats. Inget nytt har sparats. Behåll texten i chatten. Sätt upp en ny studiemapp och kopiera över dina dokument för att fortsätta spara där. Radera inte journalposter för hand.", en: "The save journal is full: it holds at most 1,000 records and 32 MiB. Nothing new has been saved. Keep the text in the chat. Set up a new study folder and copy your documents over to continue saving there. Do not delete journal records by hand." },
  JOURNAL_UNAVAILABLE: storageUnavailable,
  LAYOUT_INVALID: invalidSettings,
  LIBRARY_INVALID: invalidSettings,
  MALFORMED_YAML: invalidDocument,
  MAPPING_UNAVAILABLE: invalidDocument,
  METHOD_UNAVAILABLE: unavailableRead,
  NAME_UNAVAILABLE: saveNameUnavailable,
  NON_STRING_KEY: invalidDocument,
  NOT_ADMITTED: unavailableRead,
  NOT_A_FILE: workspaceReadTexts.NOT_A_FILE,
  NOT_A_FOLDER: workspaceReadTexts.NOT_A_FOLDER,
  NOT_FOUND: workspaceReadTexts.NOT_FOUND,
  NOT_INITIALISED: { sv: 'Studiemappen är inte ansluten eller färdigställd. Inget har ändrats. Anslut eller sätt upp mappen i din AI-app innan du försöker igen.', en: 'The study folder is not connected or complete. Nothing has changed. Connect or set up the folder in your AI app before trying again.' },
  NOT_SAVED: editNotSaved,
  NOT_WRITABLE: { sv: "Filen kan inte läggas till här eller innehåller skyddade dokumentuppgifter. Inget har sparats av den här begäran. Behåll originalfilen och välj en vanlig fil utan Sekundantens interna uppgifter.", en: "The file cannot be added here or contains protected document details. This request has saved nothing. Keep the original file and choose an ordinary file without Sekundanten’s internal details." },
  OPERATION_CONFLICT: differentOperation,
  OPERATION_DRIFT: storageUnavailable,
  OPERATION_EXPIRED: { sv: "Sparpostens giltighetstid har gått ut. Inget nytt har sparats. Läs filen innan du väljer att spara igen med ett nytt id.", en: "The save record has expired. Nothing new has been saved. Read the file before choosing to save again with a new id." },
  OPERATION_MISMATCH: differentOperation,
  OPERATION_RECORD_FULL: storageUnavailable,
  PATCH_VALIDATION_FAILED: { sv: "Texten kunde inte återges oförändrad i dokumentet. Inget har sparats. Behåll texten i chatten och kontrollera tecknen innan du försöker igen.", en: "The text could not be represented unchanged in the document. Nothing has been saved. Keep the text in the chat and check its characters before trying again." },
  POINTER_MISSING: unavailableRead,
  POINTER_TARGET_MISSING: unavailableRead,
  PROFILE_MISMATCH: invalidSettings,
  PROPERTY_LIMIT: invalidEdit,
  PROPERTY_UNSUPPORTED: invalidEdit,
  PROTECTED_KEY: invalidEdit,
  PS_NOT_READY: workspaceNotSetUp,
  READ_ONLY: notPermitted,
  READ_ONLY_RESOURCE: notPermitted,
  READ_UNAVAILABLE: unavailableRead,
  RELEASE_MISMATCH: releaseMismatch,
  REQUEST_TOO_LARGE: oversizedRequest,
  RESERVED_PROPERTY: invalidEdit,
  SCOPE_MISMATCH: { sv: 'Dokumentet hör inte till den här anslutningen. Inget har ändrats. Be AI:n kontrollera din anslutna studiemapp och välj ett dokument i listan där.', en: 'The document does not belong to this connection. Nothing has changed. Ask the AI to check your connected study folder and choose a document listed there.' },
  SERVICE_MAPPING_UNSUPPORTED: invalidDocument,
  OLD_DOCUMENT_FORMAT: olderOwnWork,
  SOURCE_CHANGED: unavailableRead,
  SOURCE_INVALID: unavailableRead,
  SOURCE_MISSING: unavailableRead,
  SOURCE_UNAVAILABLE: unavailableRead,
  STALE_REVISION: editConflict,
  TEMPLATE_MISSING: { sv: 'En mall saknas eller är inte tillgänglig. Inget har ändrats. Be den som satte upp Sekundanten kontrollera mallen.', en: 'A template is missing or unavailable. Nothing has changed. Ask the person who set up Sekundanten to check the template.' },
  STATE_LOCATION_INVALID: invalidSettings,
  TOO_LARGE: { sv: "Filen är större än gränsen på 1 MiB för att lägga till material. Inget har sparats. Du kan själv lägga originalfilen i studiemappens Osorterat.", en: "The file exceeds the 1 MiB limit for adding material. Nothing has been saved. You can put the original file in the study folder’s Osorterat yourself." },
  UNAVAILABLE: storageUnavailable,
  UNKNOWN: storageUnavailable,
  UNKNOWN_METHOD: unavailableRead,
  UNREADABLE_DOCUMENT: invalidDocument,
  UNREADABLE_OPERATION: unreadableOperation,
  UNRESOLVED_OPERATION: editUnresolved,
  UNSAFE_FILE: unsafeLocation,
  UNSAFE_PATH: unsafeLocation,
  UNSAFE_ROOT: unsafeLocation,
  UNSUPPORTED_FILE: unsafeLocation,
  UNSUPPORTED_FORMAT: unsupportedFormat,
  UNSUPPORTED_YAML: invalidDocument,
  WORKSPACE_BINDING_CHANGED: unsafeLocation,
  WORKSPACE_INVALID: invalidSettings,
  WORKSPACE_MISMATCH: { sv: 'Den valda studiemappen stämmer inte med anslutningen. Inget har ändrats. Be AI:n kontrollera den anslutna mappen innan du försöker igen.', en: 'The selected study folder does not match the connection. Nothing has changed. Ask the AI to check the connected folder before trying again.' },
  WORKSPACE_LAYOUT_MISMATCH: invalidSettings,
  WORKSPACE_NOT_PROVISIONED: workspaceNotSetUp,
  WRITER_BUSY: writerBusy,
  WRITER_UNAVAILABLE: storageUnavailable,
};

/** Complete missing prose once on the shared reply path, including historical receipts. */
export function withRefusalTexts(reply: Record<string, unknown>): Record<string, unknown> {
  const receipt = reply.receipt as Record<string, unknown> | undefined;
  const reason = reply.reason as { code?: unknown } | undefined;
  const code = reason?.code === 'JOURNAL_CAPACITY' ? reason.code : typeof reply.code === 'string' ? reply.code : receipt?.code;
  const texts = typeof code === 'string' ? refusalTexts[code] : undefined;
  if (!texts) return reply;
  return { ...reply, ...(reply.message === undefined ? { message: texts.sv } : {}),
    ...(reply.personTexts === undefined ? { personTexts: texts } : {}) };
}

/** Match the announced language exactly, as the set-up reply does. */
export const personLanguage = (value: string | null | undefined): 'sv' | 'en' => value?.toLowerCase() === 'en' ? 'en' : 'sv';

const setupUnchanged: PersonTexts = {
  sv: 'Steget kunde inte slutföras. Det här anropet har inte ändrat något. Kontrollera att Sekundanten har åtkomst till mappen innan du försöker igen.',
  en: 'The step could not be completed. This request made no changes. Check that Sekundanten can access the folder before trying again.',
};
const setupOutcomeUnknown: PersonTexts = {
  sv: 'Stegets resultat kan inte bekräftas. Filer kan ha skapats eller ändrats. Kontrollera mappen och att Sekundanten har åtkomst till den innan du försöker igen.',
  en: 'The step’s outcome cannot be confirmed. Files may have been created or changed. Check the folder and that Sekundanten can access it before trying again.',
};

/** Set-up failures retain their codes and effects; saving tools retain their saving advice. */
export function withSetupFailureTexts(reply: Record<string, unknown>, language?: string | null): Record<string, unknown> {
  const generic = typeof reply.code === 'string' ? refusalTexts[reply.code] : undefined;
  if (reply.ok !== false || generic !== storageUnavailable && generic !== unsafeLocation ||
      reply.personTexts !== undefined && reply.personTexts !== generic) return reply;
  const personTexts = reply.effect === 'none' ? setupUnchanged : setupOutcomeUnknown;
  return { ...reply, personTexts, message: personTexts[personLanguage(language)],
    ...(typeof reply.language === 'string' ? { language: personLanguage(language) } : {}) };
}

/** A mismatching file after an interrupted import remains visible; never call it absent. */
export const incompleteImportTexts = (name: string) => ({
  sv: `Filen ${name} kan vara ofullständig efter en avbruten import. Den har inte ersatts i det här steget. Jämför den med originalfilen. Vill du spara en fullständig kopia kan du be AI:n lägga till originalet på nytt; kopian får ett nytt namn om det behövs.`,
  en: `The file ${name} may be incomplete after an interrupted import. It has not been replaced in this step. Compare it with the original file. To save a complete copy, ask the AI to add the original again; the copy gets a new name if needed.`,
});

export const usageStartNotice = {
  sv: 'Utvecklarläget är på: Sekundanten för en användningslogg på den här datorn, utan innehåll och utan filnamn. Stäng av det med inställningen Utvecklarläge.',
  en: 'Developer mode is on: Sekundanten keeps a usage log on this computer, with no content and no file names. Turn it off with the setting Developer mode.',
};
export const usageLocalDisclosure = {
  sv: 'Utvecklarläge är på. En användningslogg utan texter, filnamn eller sökvägar sparas på din dator. Poster äldre än 30 dagar tas bort nästa gång Sekundanten startar eller registrerar aktivitet. Inget skickas automatiskt.',
  en: 'Developer mode is on. A usage log without text, file names or paths is kept on your computer. Entries older than 30 days are removed when Sekundanten next starts or records activity. Nothing is sent automatically.',
};
export const usageExportTexts = {
  exported: {
    sv: 'En lokal kopia av användningsloggen finns i usage-export.jsonl i Sekundantens loggmapp. Du kan själv skicka filen till dem som bygger Sekundanten. Inget har skickats.',
    en: 'A local copy of the usage log is in usage-export.jsonl in Sekundanten’s log folder. You can send the file yourself to those who build Sekundanten. Nothing has been sent.',
  },
  empty: {
    sv: 'Det finns inga aktuella poster i användningsloggen att exportera. Inget har skickats.',
    en: 'There are no current usage-log entries to export. Nothing has been sent.',
  },
  truncated: {
    sv: 'De senaste posterna i användningsloggen som ryms finns i usage-export.jsonl i Sekundantens loggmapp. Äldre poster fick inte plats. Du kan själv skicka filen till dem som bygger Sekundanten. Inget har skickats.',
    en: 'The newest usage-log entries that fit are in usage-export.jsonl in Sekundanten’s log folder. Earlier entries did not fit. You can send the file yourself to those who build Sekundanten. Nothing has been sent.',
  },
  failed: {
    sv: 'Exporten av användningsloggen kunde inte slutföras. Försök igen senare. Inget har skickats.',
    en: 'The usage-log export could not be completed. Try again later. Nothing has been sent.',
  },
};
export const usageBoxNotice = {
  sv: 'Utvecklarläge är på i den här boxen. Administratören kan läsa användningsloggen och kan skicka den vidare till dem som utvecklar Sekundanten. Loggen innehåller inga texter eller filnamn och sparas lokalt. Poster äldre än 30 dagar tas bort nästa gång Sekundanten startar eller registrerar aktivitet. Ingen användningslogg skrivs om dig innan du bekräftar meddelandet här. Välj Avböj användningsloggning här om du vill säga nej; då slutar loggningen för dig och dina tidigare rader tas bort.',
  en: 'Developer mode is on in this box. The administrator can read the usage log and may send it to the people developing Sekundanten. The log contains no text or file names and is kept locally. Entries older than 30 days are removed when Sekundanten next starts or records activity. No usage log is written about you before you confirm this notice here. Choose Stop usage logging here to say no; logging about you then stops and your earlier lines are removed.',
};
export function usageLocalReminder() {
  return {
    sv: 'Utvecklarläget är på: Sekundanten för en användningslogg på den här datorn. Vill du skicka den till dem som bygger Sekundanten, be om en export av användningsloggen och skicka sedan filen själv.',
    en: 'Developer mode is on: Sekundanten keeps a usage log on this computer. To send it to those who build Sekundanten, ask for a usage export, then send the file yourself.',
  };
}
export const usageBoxReminder = {
  sv: 'Utvecklarläge är på i den här boxen. Administratören kan läsa användningsloggen och kan skicka den vidare till dem som utvecklar Sekundanten. Loggen innehåller inga texter eller filnamn och sparas lokalt. Poster äldre än 30 dagar tas bort nästa gång Sekundanten startar eller registrerar aktivitet. Välj Avböj användningsloggning i anslutningen där du bekräftade meddelandet om du vill säga nej; då slutar loggningen för dig och dina tidigare rader tas bort.',
  en: 'Developer mode is on in this box. The administrator can read the usage log and may send it to the people developing Sekundanten. The log contains no text or file names and is kept locally. Entries older than 30 days are removed when Sekundanten next starts or records activity. Choose Stop usage logging in the connection where you confirmed the notice to say no; logging about you then stops and your earlier lines are removed.',
};
export function usageSetupNotice(base: { sv: string; en: string }, developer: boolean) {
  return developer ? { sv: `${base.sv} ${usageLocalDisclosure.sv}`, en: `${base.en} ${usageLocalDisclosure.en}` } : base;
}
export function usageSummary(base: { sv: string; en: string }, box: boolean) {
  const notice = box ? usageBoxNotice : usageLocalDisclosure;
  return { sv: `${base.sv} ${notice.sv}`, en: `${base.en} ${notice.en}` };
}

export const boxReadingSummary = { sv: 'Läs den valda arbetsytans mappar och filer.', en: 'Read the selected workspace folders and files.' };

export const usageNoticeAcknowledgement = { sv: 'Jag har läst meddelandet', en: 'I have read the notice' };
export const usageStopLabel = { sv: 'Avböj användningsloggning', en: 'Stop usage logging' };
export const usageNoticeConfirmed = { sv: 'Du har bekräftat meddelandet. Användningsloggningen är på.', en: 'You have confirmed the notice. Usage logging is on.' };
export const usageLoggingStopped = { sv: 'Användningsloggningen har stoppats för dig och dina tidigare rader har tagits bort.', en: 'Usage logging about you has stopped and your earlier lines have been removed.' };

export const usageChoiceDescriptions = { notice: 'Acknowledge the supplied usage-log notice on the person’s explicit action.', stop: 'Stop this person’s usage logging and remove earlier usage entries.' };
