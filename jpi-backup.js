//node --inspect-brk=9229 /home/pi/.local/scripts/jpi-backup.js
//await new Promise(r => setTimeout(r, 1000)); //1000ms warten

"use strict";

//===================================================================================
//brief: hier die zu sichernden Dateien bzw. Verzeichnisse eingeben
//eingabeformat: "@nasDir; @zu sichernde raspi-dateien/verzeichnisse; @--exclude file/dir; @--exclude file/dir..." 
const tasks = [
   "apache; /var/www/html",
   "etc; /etc",
   "home-pi; /home/pi; --exclude='/home/pi/.local/bin'",
]

//===================================================================================

const fs = require('fs');
const path = require('path');
const {execSync} = require('child_process');
const { exit } = require('process');
const { isStringOneByteRepresentation } = require('v8');

const logFile = "/home/pi/logs/jpi-backup.log";
const mountDir = "/home/fritznas/";
const nasDir = "//fritz.box/fritz.nas/nas_ext/jpi/";
const authFritznas = "/home/pi/.credentials/fritznas-pi";
const authMariadb = "/home/pi/.credentials/mariadb";

//-----------------------------------------------------------------------------------
//brief: formatiert @datum yyyy-mm-dd hh:mm:ss
function getFormattedDate(datum) {
   const year = datum.getFullYear();
   const month = String(datum.getMonth() + 1).padStart(2, '0');
   const day = String(datum.getDate()).padStart(2, '0');
   const hour = String(datum.getHours()).padStart(2, '0');
   const minute = String(datum.getMinutes()).padStart(2, '0');
   const second = String(datum.getSeconds()).padStart(2, '0');
 
   // return `${year}-${month}-${day}-o-${hour}:${minute}:${second}`;
   return `${year}-${month}-${day}_${hour}-${minute}-${second}`;
 }

//-----------------------------------------------------------------------------------
//brief: schreibt @err ins logfile
function writeLog(err) {
   if (err.includes("sudo umount") || err.includes("Removing leading")) return;
   fs.appendFileSync(logFile, `${getFormattedDate(new Date())}: ${err}\n`);
}

//-----------------------------------------------------------------------------------
//brief: führt system-Kommando 'cmd' synchron aus
//input: @cmd: auszuführendes system-Kommando
//       @onErrorTerminate = true beendet das Programm, wenn ein Fehler auftritt
//       @noError = true -> fehler wird nicht gezählt und nicht im log eingetragen
function run(cmd, onErrorTerminate = false, noError = false) {
    try {
      execSync(cmd, { stdio: 'ignore' }); //inherit anstatt ignore für fehlersuche -> stdio, sterr landen in konsole
      return true;
    } catch (error) {
      if (!noError) { //umount fehler nicht zählen
         errors += 1; 
         writeLog("Fehler in run: " + error.message);
      }

      if (!onErrorTerminate) return false;
     
      writeLog(`- Datensicherung jpi-backup.js mit ${errors} Fehler(n) abgeschlossen`);
      exit(1); //programmabbruch
    }
}

//-----------------------------------------------------------------------------------
//brief: löscht ältere dateien, behält nur die 'keepCount' aktuellsten
//input: @dir: directory in dem die älteste datei gelöscht werden soll
function deleteOldFiles(dir, keepCount) {
    const files = fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => {
            const filePath = path.join(dir, entry.name);

            return {
                path: filePath,
                mtime: fs.statSync(filePath).mtimeMs
            };
        });

    files.sort((a, b) => b.mtime - a.mtime); // neueste dateien zuerst

    // Ältere Dateien löschen
    for (const file of files.slice(keepCount)) {
        fs.unlinkSync(file.path);
        //console.log(`Gelöscht: ${file.path}`);
    }
}

//-----------------------------------------------------------------------------------
//brief: kopiert die iobroker-backups von mountDir/daily/iobroker zu mountDir/weekly/iobroker bzw. zu mountDir/monthly/iobroker
//input: @datum: das datum an dem dieses script gerade ausgeführt wird
//       @zielDir: das ziel-verzeichnis für die kopien (mountDir/weekly bzw. mountDir/monthly)
//       @min: anzahl der dateien, die im zielverzeichnis mindestens erhalten bleiben sollen 
function copyIobroker(datum, zielDir, min) {
   let dir = `${mountDir}daily/iobroker/`;

   try {
      const files = fs.readdirSync(dir, { withFileTypes: true }) //alle dateien aus dir; keine directories
         .filter(entry => entry.isFile())
         .map(entry => {
            const filePath = path.join(dir, entry.name);

            return {
                  path: filePath,
                  mtime: fs.statSync(filePath).mtimeMs
            };
         });

      if (files.length < 2) return;
      
      files.sort((a, b) => b.mtime - a.mtime);  //neueste dateien zuerst

      for (const file of files.slice(0, 2)) { //die beiden aktuellsten kopieren
         if (new Date(file.mtime).toDateString() !== new Date(datum).toDateString()) continue; //nur dateien mit dem aktuellen datum kopieren
         //console.log(`pfad: ${file.path}, datei: ${path.join(zielDir, path.basename(file.path))}`);
         fs.copyFileSync(file.path, path.join(zielDir, path.basename(file.path)));
      }

      deleteOldFiles(zielDir, min*2); //2 dateien pro sicherung (iobroker + javasript)
   } catch (err) {
      writeLog("Fehler in copyIobroker: " + err.message);
   }
}

//-----------------------------------------------------------------------------------
function save() {
   const datum = new Date(); //aktuelles datum
   let dir = mountDir; //schreiben in mountDir bewirkt schreiben in nasDir (z. B.: //fritz.box/fritz.nas/nas_ext/jpi/daily)
   let count = 6; //anzahl aufzubewahrender Dateien (6 fürs daily-verzeichnis; 'montag' kommt ins weekly-verzeichnis)
   
   if (datum.getDate() == 1) { //monatserster?
      count = 3;
      dir += "monthly/";
   } else if (datum.getDay() == 1) { //montag?
      count = 4;
      dir += "weekly/";
   } else dir += "daily/";

   //--- tar-ausdrücke aus array 'tasks' zusammensetzen und ausführen
   tasks.forEach((task) => {
      let tokens = task.split(";");
      if (tokens.length < 2) return;

      let realDir = dir + tokens[0];
      if (!fs.existsSync(realDir)) fs.mkdirSync(realDir); //verzeichnis erstellen, falls nicht vorhanden (eine ebene!)
      let file = `${realDir}/${getFormattedDate(new Date())}_${tokens[0]}_backup.tar.gz`;

      let exclude="";
      tokens.forEach((token) => {if (token.startsWith(" --exclude")) exclude += token;}); 
      
      run(`tar${exclude} -czf ${file}${tokens[1]}`); //tar-cmd ausführen
      deleteOldFiles(realDir, count); //älteste datei löschen
   });

   //--- mariadb
   const excludedDbs = [   //(auszuschliessende dbs hier eintragen)
      "information_schema",
      "performance_schema",
      "sys",
      "nema",
      "nemabattle",
      "nema_prod",
      "nematemp"
   ];

   const excludeArgs = excludedDbs //(erzeugt für jede auszuschliessende db den string '--ignore-database=db')
      .map(db => `--ignore-database=${db}`)
      .join(" ");

   const mariaFile = `${dir}mariadb/${getFormattedDate(datum)}_mariadb_backup.sql.gz`;
   
   run(`sudo mariadb-dump --defaults-extra-file=${authMariadb} \
      --all-databases \
      ${excludeArgs} \
      --routines \
      --triggers \
      --events \
      --lock-all-tables \
      | gzip > ${mariaFile}`);

   deleteOldFiles(`${dir}mariadb/`, count);

   //--- evcc (sqlite3 /var/lib/evcc/evcc.db ".backup '/home/pi/temp/evcc_backup.db'")
   //lokale zwischenspeicherung nötig, da sqlite nicht mit cifs-fritznas zusammen arbeitet
   const sourceFile = "/var/lib/evcc/evcc.db"; 
   const destFile = `${dir}evcc/${getFormattedDate(datum)}_evcc_backup.db`;
   const tempFile = "/home/pi/temp/evcc_backup.db";

   if (run(`sqlite3 '${sourceFile}' ".backup '${tempFile}'"`)) {  //backup in temp-verzeichnis
      run(`cp '${tempFile}' '${destFile}'`);                      //nach fritzbox kopieren   
   }
   
   deleteOldFiles(`${dir}evcc/`, count);

   //--- am monats-ersten bzw. montags iobroker-dateien kopieren
   if (count == 3 || count == 4) copyIobroker(datum, `${dir}iobroker/`, count);
}

//-----------------------------------------------------------------------------------
function init() {
   process.on('exit', () => { //exit-handler (aufräumen)
      run(`sudo umount ${mountDir}`, false, true);
   });

   run(`sudo umount ${mountDir}`, false, true); //async:  exec(`sudo umount ${mountDir}`, (error, stdout, stderr) => {}); //prophylaktisch: umount fritzbox
   
   let cmd = `sudo mount -t cifs -o credentials=${authFritznas},noserverino,rw,uid=pi,gid=pi,file_mode=0777,dir_mode=0777,vers=3.1.1 ${nasDir} ${mountDir}`;
   run(cmd, true); //fritzbox mounten; exit bei mount-fehler
}

//-----------------------------------------------------------------------------------
//brief: start von jpi-backup.js
let errors = 0;

init();
save();
writeLog(`- Datensicherung jpi-backup.js mit ${errors} Fehler(n) abgeschlossen`);