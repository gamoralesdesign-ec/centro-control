// Entrada al centro de control con Google o con usuario y PIN.
// Propiedades del script (las pone el dueño a mano, nunca en el código):
//   CLAVE_PANEL       la clave larga del panel
//   CORREOS           correos de Google permitidos, separados por comas
//   GOOGLE_CLIENT_ID  id de cliente web de Google Cloud
//   USUARIO_nombre    PIN de 6 a 12 números; en el primer ingreso se guarda cifrado
//   ROLES_nombre      roles del usuario separados por comas (los escribe el panel)
//   CHATS_nombre      «si»: puede leer los chats de WhatsApp (solo lo da el superadministrador)
//   GEMINI_KEY        llave del asistente para todos (la guarda el administrador desde el panel)
// Al ingresar se entrega una sesión firmada de 30 días: con ella el panel usa el correo y anota,
// sin pegar llaves en ningún equipo. Quitar un usuario o cambiar sus roles surte efecto al instante.

var FALLOS_USUARIO = 5, ESPERA_MIN = 15, FALLOS_TODOS = 30;
var ROLES = ['admin', 'contabilidad', 'marketing', 'ventas'];
var DIAS_SESION = 30, FALLOS_CLAVE = 20;

function acceso(p) {
  var props = PropertiesService.getScriptProperties();
  if (p.op === 'acceso-info') {
    var hayPin = Object.keys(props.getProperties()).some(function (k) { return k.indexOf('USUARIO_') === 0; });
    return { google: props.getProperty('CORREOS') ? props.getProperty('GOOGLE_CLIENT_ID') || '' : '', pin: hayPin };
  }
  if (p.op === 'acceso-admin') return administrar(props, p);
  if (p.op === 'acceso-mi-pin') return miPin(props, p);
  var clave = props.getProperty('CLAVE_PANEL');
  if (!clave) throw new Error('sin-configurar');
  if (p.op === 'acceso-google') return permiso(props, clave, 'g:' + validarGoogle(props, String(p.credencial || '')));
  if (p.op === 'acceso-pin') return permiso(props, clave, validarPin(props, String(p.usuario || ''), String(p.pin || '')));
  if (p.op === 'acceso-clave') { validarClave(props, clave, String(p.clave || '')); return permiso(props, clave, '*'); }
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
  return String(t.email).toLowerCase();
}

function validarClave(props, clave, dada) {
  var ahora = Date.now(), f = JSON.parse(props.getProperty('FALLOS_CLAVE') || '{"n":0,"desde":0}');
  if (ahora - f.desde > 3600000) f = { n: 0, desde: ahora };
  if (f.n >= FALLOS_CLAVE) throw new Error('bloqueado');
  if (dada === clave) return;
  f.n++;
  props.setProperty('FALLOS_CLAVE', JSON.stringify(f));
  throw new Error('datos');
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
        guardado = 'sha:' + sal + ':' + huella(sal, guardado);
        props.setProperty(clavePin, guardado);
      }
    }
    var partes = String(guardado || '').split(':');
    if (partes.length === 3 && huella(partes[1], pin) === partes[2]) {
      if (mio.n) props.deleteProperty('FALLOS_' + nombre);
      return nombre;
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

// Qué puede abrir cada usuario. El administrador abre todo; los demás reciben una clave que solo
// sirve para el paquete de sus roles (la misma cuenta que hace generar.py).
function permiso(props, clave, quien) {
  var roles = rolesPara(props, quien);
  if (!roles.length) throw new Error('sin-rol');
  var r = { usuario: quien.indexOf('g:') === 0 ? quien.slice(2) : quien, roles: roles, sesion: firmar(props, quien),
    ia: props.getProperty('GEMINI_KEY') || '' };
  if (roles.indexOf('admin') >= 0) { r.clave = clave; return r; }
  var firma = Utilities.computeHmacSha256Signature('rol:' + roles.join(','), clave, Utilities.Charset.UTF_8);
  r.clave = Utilities.base64Encode(firma);
  r.paquete = 'r-' + roles.join('-') + '.json';
  return r;
}

// Roles vigentes de quien pide: se leen en cada pedido, así un cambio surte efecto al instante.
function rolesPara(props, quien) {
  if (quien === '*' || quien === jefeDe(props)) return ['admin'];
  if (quien.indexOf('g:') === 0) {
    var correo = quien.slice(2);
    if (String(props.getProperty('CORREOS') || '').toLowerCase().split(/[\s,;]+/).indexOf(correo) < 0) return [];
    var puestos = rolesDe(props, correo);
    return puestos.length ? puestos : ['admin'];
  }
  if (!props.getProperty('USUARIO_' + quien)) return [];
  var roles = rolesDe(props, quien);
  return roles.indexOf('admin') >= 0 ? ['admin'] : roles;
}

// La sesión es «usuario|vence» en hexadecimal seguido de su firma. Cambiar la clave del panel las anula todas.
function hex(bytes) {
  return bytes.map(function (b) { return ((b + 256) % 256 + 256).toString(16).slice(1); }).join('');
}

function firmaDe(props, texto) {
  var secreto = props.getProperty('SESION_SECRETO');
  if (!secreto) { secreto = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('SESION_SECRETO', secreto); }
  return hex(Utilities.computeHmacSha256Signature(texto, secreto + '|' + (props.getProperty('CLAVE_PANEL') || ''), Utilities.Charset.UTF_8));
}

function firmar(props, quien) {
  var cuerpo = hex(Utilities.newBlob(quien + '|' + (Date.now() + DIAS_SESION * 86400000)).getBytes());
  return cuerpo + firmaDe(props, cuerpo);
}

function identificar(llave) {
  var props = PropertiesService.getScriptProperties(), k = String(llave || ''), fija = props.getProperty('LLAVE');
  if (fija && k === fija) return { usuario: '*', roles: ['admin'] };
  if (!/^[0-9a-f]{80,}$/.test(k)) throw new Error('llave');
  var cuerpo = k.slice(0, -64);
  if (firmaDe(props, cuerpo) !== k.slice(-64)) throw new Error('sesion');
  var partes = Utilities.newBlob(cuerpo.match(/../g).map(function (x) { var n = parseInt(x, 16); return n > 127 ? n - 256 : n; })).getDataAsString().split('|');
  var roles = Number(partes[1]) > Date.now() ? rolesPara(props, partes[0]) : [];
  if (!roles.length) throw new Error('sesion');
  return { usuario: partes[0], roles: roles };
}

// Lo que cada rol puede pedir al puente.
function exigirPermiso(quien, p) {
  // Hay conversaciones personales: ni siquiera un administrador las ve sin permiso expreso.
  if (p.op === 'chats') { if (!veChats(PropertiesService.getScriptProperties(), quien.usuario)) throw new Error('permiso'); return; }
  var tiene = function () { return [].slice.call(arguments).some(function (r) { return quien.roles.indexOf(r) >= 0; }); };
  if (tiene('admin')) return;
  var ok = false;
  if (p.op === 'gmail') ok = tiene('ventas');
  else if (p.op === 'anotar') {
    if (p.que === 'subido') ok = tiene('marketing', 'ventas');
    else if (p.que === 'cobro') ok = tiene('ventas', 'contabilidad');
    else if (p.que === 'venta' || p.que === 'cotizacion' || p.que === 'editar' || p.que === 'eliminar') ok = tiene('ventas');
    else ok = tiene('ventas', 'marketing');
  } else if (p.op === 'conta') {
    if (tiene('contabilidad')) ok = true;
    else if (tiene('ventas')) ok = ['leer', 'resumen', 'orden', 'estado', 'cotizacion'].indexOf(p.que) >= 0 || (p.que === 'movimiento' && p.tipo === 'cobro')
      || ((p.que === 'editar' || p.que === 'anular') && (p.tipo === 'orden' || p.tipo === 'cotizacion'));
  }
  if (!ok) throw new Error('permiso');
}

// Ventas sin contabilidad no recibe gastos ni inventario.
function recortar(quien, r) {
  if (quien.roles.indexOf('admin') >= 0 || quien.roles.indexOf('contabilidad') >= 0) return r;
  if (r.movimientos) r.movimientos = r.movimientos.filter(function (m) { return m.tipo === 'cobro'; });
  if (r.inventario) r.inventario = [];
  if (r.resumen) r.resumen.gastos = 0;
  return r;
}

function miPin(props, p) {
  var quien = identificar(p.s).usuario;
  if (!props.getProperty('USUARIO_' + quien)) throw new Error('sin-pin');
  validarPin(props, quien, String(p.actual || ''));
  ponerPin(props, quien, String(p.nuevo || ''));
  return { ok: true };
}

function ponerPin(props, nombre, pin) {
  if (!/^\d{6,12}$/.test(pin) || /^(\d)\1+$/.test(pin) || '01234567890123'.indexOf(pin) >= 0) throw new Error('pin-debil');
  var sal = Utilities.getUuid();
  props.setProperty('USUARIO_' + nombre, 'sha:' + sal + ':' + huella(sal, pin));
  props.deleteProperty('FALLOS_' + nombre);
}

function jefeDe(props) {
  return String(props.getProperty('ADMIN') || 'gary').toLowerCase();
}

// Superadministrador: la clave del panel, el usuario jefe o el primer correo de CORREOS.
function veChats(props, quien) {
  if (quien === '*' || quien === jefeDe(props)) return true;
  if (quien.indexOf('g:') === 0) {
    var correo = quien.slice(2);
    if (String(props.getProperty('CORREOS') || '').toLowerCase().split(/[\s,;]+/).filter(String)[0] === correo) return true;
    return props.getProperty('CHATS_' + correo) === 'si';
  }
  return props.getProperty('CHATS_' + quien) === 'si';
}

function rolesDe(props, nombre) {
  var puestos = String(props.getProperty('ROLES_' + nombre) || '').split(',');
  return ROLES.filter(function (r) { return puestos.indexOf(r) >= 0; });   // ordenados y sin repetir
}

// Crear, cambiar PIN o roles y quitar usuarios desde el panel. Cada pedido exige el PIN del
// administrador (propiedad ADMIN; si no existe, «gary»), con el mismo bloqueo que el ingreso.
function administrar(props, p) {
  var jefe = jefeDe(props);
  validarPin(props, jefe, String(p.pin || ''));
  var nombre = String(p.usuario || '').trim().toLowerCase();
  if (p.accion === 'guardar') {
    var nuevo = String(p.nuevo || '');
    var pedidos = Array.isArray(p.roles) ? p.roles : [];
    var roles = ROLES.filter(function (r) { return pedidos.indexOf(r) >= 0; });
    var existe = !!props.getProperty('USUARIO_' + nombre);
    if (!/^[a-z0-9._-]{3,20}$/.test(nombre)) throw new Error('nombre');
    if (nombre !== jefe && !roles.length) throw new Error('sin-roles');
    if (nuevo || !existe) {
      ponerPin(props, nombre, nuevo);
    }
    if (nombre !== jefe) {
      props.setProperty('ROLES_' + nombre, roles.join(','));
      if (p.chats === true) props.setProperty('CHATS_' + nombre, 'si'); else props.deleteProperty('CHATS_' + nombre);
    }
  } else if (p.accion === 'quitar') {
    if (nombre === jefe) throw new Error('admin');
    props.deleteProperty('USUARIO_' + nombre);
    props.deleteProperty('ROLES_' + nombre);
    props.deleteProperty('CHATS_' + nombre);
    props.deleteProperty('FALLOS_' + nombre);
  } else if (p.accion === 'ia-guardar') {
    var ia = String(p.llave || '').trim();
    if (!/^[\x21-\x7e]{20,500}$/.test(ia)) throw new Error('ia');   // hay llaves de Google con punto
    props.setProperty('GEMINI_KEY', ia);
  } else if (p.accion === 'ia-quitar') {
    props.deleteProperty('GEMINI_KEY');
  } else if (p.accion !== 'lista') throw new Error('operación desconocida');
  var usuarios = Object.keys(props.getProperties())
    .filter(function (k) { return k.indexOf('USUARIO_') === 0; })
    .map(function (k) { return k.slice(8); }).sort()
    .map(function (n) { return { nombre: n, roles: n === jefe ? ['admin'] : rolesDe(props, n), chats: veChats(props, n) }; });
  return { usuarios: usuarios, admin: jefe, ia: !!props.getProperty('GEMINI_KEY') };
}

function huella(sal, pin) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, sal + '|' + pin, Utilities.Charset.UTF_8));
}
