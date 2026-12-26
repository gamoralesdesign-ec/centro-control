// Entrada al centro de control con Google o con usuario y PIN.
// Propiedades del script (las pone el dueño a mano, nunca en el código):
//   CLAVE_PANEL       la clave larga del panel
//   CORREOS           correos de Google permitidos, separados por comas
//   GOOGLE_CLIENT_ID  id de cliente web de Google Cloud
//   USUARIO_nombre    PIN de 6 a 12 números; en el primer ingreso se guarda cifrado

var FALLOS_USUARIO = 5, ESPERA_MIN = 15, FALLOS_TODOS = 30;

function acceso(p) {
  var props = PropertiesService.getScriptProperties();
  if (p.op === 'acceso-info') {
    var hayPin = Object.keys(props.getProperties()).some(function (k) { return k.indexOf('USUARIO_') === 0; });
    return { google: props.getProperty('CORREOS') ? props.getProperty('GOOGLE_CLIENT_ID') || '' : '', pin: hayPin };
  }
  var clave = props.getProperty('CLAVE_PANEL');
  if (!clave) throw new Error('sin-configurar');
  if (p.op === 'acceso-google') { validarGoogle(props, String(p.credencial || '')); return { clave: clave }; }
  if (p.op === 'acceso-pin') { validarPin(props, String(p.usuario || ''), String(p.pin || '')); return { clave: clave }; }
  throw new Error('operación desconocida');
}

function validarGoogle(props, credencial) {
  var r = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credencial), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('datos');
  var t = JSON.parse(r.getContentText());
  var permitidos = String(props.getProperty('CORREOS') || '').toLowerCase().split(/[\s,;]+/).filter(String);
  if (t.aud !== props.getProperty('GOOGLE_CLIENT_ID')
      || (t.iss !== 'accounts.google.com' && t.iss !== 'https://accounts.google.com')
      || !(Number(t.exp) * 1000 > Date.now())
      || String(t.email_verified) !== 'true'
      || permitidos.indexOf(String(t.email || '').toLowerCase()) < 0) throw new Error('datos');
}

function validarPin(props, usuario, pin) {
  var candado = LockService.getScriptLock();
  candado.waitLock(20000);   // un intento a la vez: no se puede probar en paralelo
  try {
    var ahora = Date.now();
    var todos = JSON.parse(props.getProperty('FALLOS') || '{"n":0,"desde":0}');
    if (ahora - todos.desde > 3600000) todos = { n: 0, desde: ahora };
    if (todos.n >= FALLOS_TODOS) throw new Error('bloqueado');

    var nombre = usuario.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    var clavePin = 'USUARIO_' + nombre;
    var guardado = nombre ? props.getProperty(clavePin) : null;
    var mio = JSON.parse(props.getProperty('FALLOS_' + nombre) || '{"n":0,"hasta":0}');
    if (mio.hasta > ahora) throw new Error('bloqueado');

    if (guardado && guardado.indexOf('sha:') !== 0) {
      if (!/^\d{6,12}$/.test(guardado)) guardado = null;   // PIN corto o con letras: no sirve
      else {
        var sal = Utilities.getUuid();
        guardado = 'sha:' + sal + ':' + resumen(sal, guardado);
        props.setProperty(clavePin, guardado);
      }
    }
    var partes = String(guardado || '').split(':');
    if (partes.length === 3 && resumen(partes[1], pin) === partes[2]) {
      if (mio.n) props.deleteProperty('FALLOS_' + nombre);
      return;
    }
    todos.n++;
    props.setProperty('FALLOS', JSON.stringify(todos));
    if (guardado) {
      mio.n++;
      if (mio.n >= FALLOS_USUARIO) mio = { n: 0, hasta: ahora + ESPERA_MIN * 60000 };
      props.setProperty('FALLOS_' + nombre, JSON.stringify(mio));
    }
    throw new Error('datos');
  } finally {
    candado.releaseLock();
  }
}

function resumen(sal, pin) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, sal + '|' + pin, Utilities.Charset.UTF_8));
}
