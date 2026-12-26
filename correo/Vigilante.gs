/**
 * Vigilante del centro de control, desde Google (independiente de GitHub).
 * Cada hora revisa la página y la hoja; repone la tarea del correo si falta.
 * Avisa a la propia cuenta solo cuando algo cambia, o cada 12 horas si sigue fallando.
 */
var PANEL = 'https://gamoralesdesign-ec.github.io/centro-control/';

// Ejecutar una sola vez: deja la tarea cada hora y manda un correo de prueba.
function instalarVigilante() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'vigilar') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('vigilar').timeBased().everyHours(1).create();
  avisar('Vigilante activado', 'Revisaré el centro de control cada hora y escribiré aquí si algo falla.\n\n' + PANEL);
  vigilar();
}

function vigilar() {
  var fallas = [];
  try {
    var r = UrlFetchApp.fetch(PANEL + '?v=' + Date.now(), { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) fallas.push('La página responde ' + r.getResponseCode() + '.');
    else {
      var fecha = r.getAllHeaders()['Last-Modified'] || r.getAllHeaders()['last-modified'];
      var horas = (Date.now() - new Date(fecha).getTime()) / 3600000;
      if (horas > 4) fallas.push('La página no se actualiza hace ' + Math.round(horas) + ' horas.');
    }
  } catch (e) { fallas.push('No pude abrir la página: ' + e.message); }
  try {
    SpreadsheetApp.openById(HOJA).getSheets();
  } catch (e) { fallas.push('No pude abrir la hoja de datos: ' + e.message); }
  try {
    var hayCorreo = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'anotarCorreo'; });
    if (!hayCorreo) {
      ScriptApp.newTrigger('anotarCorreo').timeBased().everyHours(1).create();
      avisar('Reparado: lectura del correo', 'La tarea que anota el correo cada hora no estaba; ya la repuse.');
    }
  } catch (e) { fallas.push('No pude revisar la tarea del correo: ' + e.message); }

  var props = PropertiesService.getScriptProperties();
  var antes = props.getProperty('VIGIA_ESTADO') || '';
  var ultimo = Number(props.getProperty('VIGIA_AVISO') || 0);
  var ahora = fallas.length ? 'falla' : 'ok';   // nunca vacío: el editor no deja guardar propiedades vacías
  if (fallas.length && (antes !== 'falla' || Date.now() - ultimo > 12 * 3600000)) {
    avisar('Algo falla en el centro de control', fallas.join('\n') + '\n\n' + PANEL);
    props.setProperty('VIGIA_AVISO', String(Date.now()));
  } else if (!fallas.length && antes === 'falla') {
    avisar('El centro de control volvió a funcionar', PANEL);
  }
  props.setProperty('VIGIA_ESTADO', ahora);
  console.log(fallas.length ? fallas.join(' | ') : 'Todo funciona.');
}

function avisar(asunto, cuerpo) {
  var yo = Gmail.Users.getProfile('me').emailAddress;
  var mensaje = 'To: ' + yo + '\r\n'
    + 'Subject: =?UTF-8?B?' + Utilities.base64Encode('Fundiseños · ' + asunto, Utilities.Charset.UTF_8) + '?=\r\n'
    + 'MIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n'
    + Utilities.base64Encode(cuerpo, Utilities.Charset.UTF_8);
  Gmail.Users.Messages.send({ raw: Utilities.base64EncodeWebSafe(mensaje, Utilities.Charset.UTF_8) }, 'me');
}
