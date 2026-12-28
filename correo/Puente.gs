/**
 * Puente del centro de control: deja el correo conectado y anota en la hoja.
 * Se publica como aplicación web. Solo responde a quien envía la llave creada con crearLlave(),
 * que se pega una vez en cada equipo y nunca se publica ni se guarda en la hoja.
 * Para cortar el acceso: ejecutar borrarLlave() o eliminar la implementación.
 */

// Dirección de la implementación. La llave que se pega en Ajustes lleva dirección y secreto juntos.
var URL_APP = 'https://script.google.com/macros/s/AKfycbyT9oukjxkqjHjx58Qc-Sjb2_mMU6x1feALVLXlzdsuvqWNfq3ba3GUinSQhphNKOgP/exec';

// Ejecutar a mano una vez. La llave sale en el registro de ejecución.
function crearLlave() {
  var k = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('LLAVE', k);
  console.log('Llave de conexión (pega la línea completa en Ajustes y no la compartas):\n' + URL_APP + '|' + k);
}

// Pide los permisos que hayan quedado sin marcar y prueba que Gmail responda.
function autorizar() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  var r = gmail([{ ruta: 'profile' }])[0];
  console.log(r.estado === 200 ? 'Listo: el puente ya puede leer el correo.' : 'Gmail respondió ' + r.estado);
}

function borrarLlave() {
  PropertiesService.getScriptProperties().deleteProperty('LLAVE');
}

function doPost(e) {
  var r;
  try {
    var p = JSON.parse(e.postData.contents);
    // Aviso de Zernio: solo dispara la revisión; del contenido recibido no se usa nada.
    if ((p.event || p.type) === 'message.received') { revisarWhatsApp(); r = { ok: true }; }
    else if (/^acceso-/.test(String(p.op))) r = acceso(p);   // ingresar no necesita sesión
    else {
      var quien = identificar(p.k);
      exigirPermiso(quien, p);
      if (p.op === 'gmail') r = { respuestas: gmail(p.pedidos) };
      else if (p.op === 'anotar') r = anotar(p);
      else if (p.op === 'conta') r = recortar(quien, conta(p));
      else if (p.op === 'chats') r = chats(p);
      else throw new Error('operación desconocida');
    }
  } catch (err) {
    r = { error: String(err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON);
}

// Reenvía a Gmail solo lo que usa la bandeja. Sin borrado permanente.
function gmail(pedidos) {
  var token = ScriptApp.getOAuthToken();
  var listos = pedidos.map(function (x) {
    var ruta = String(x.ruta), metodo = String(x.metodo || 'GET').toUpperCase();
    if (!/^(profile|threads|messages|drafts)([\/?]|$)/.test(ruta) || /\.\.|:\/\/|#|batchDelete/.test(ruta)
        || ['GET', 'POST', 'PUT'].indexOf(metodo) < 0) throw new Error('pedido no permitido');
    var q = {
      url: 'https://gmail.googleapis.com/' + (x.subir ? 'upload/' : '') + 'gmail/v1/users/me/' + ruta,
      method: metodo.toLowerCase(), headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
    };
    if (x.cuerpo) { q.contentType = x.tipo; q.payload = Utilities.base64Decode(x.cuerpo); }
    return q;
  });
  return UrlFetchApp.fetchAll(listos).map(function (r) {
    return { estado: r.getResponseCode(), texto: r.getContentText('UTF-8') };
  });
}

var CANALES = ['WhatsApp', 'Instagram', 'Facebook', 'TikTok', 'Google', 'Sitio web', 'Biolink Instagram', 'Radio', 'Referido', 'Otro'];
var ORIGENES = ['Nuevo', 'Recomendado', 'Recompra'];

function anotar(p) {
  var candado = LockService.getScriptLock();
  candado.waitLock(20000);
  try {
    var libro = SpreadsheetApp.openById(HOJA);
    var hoy = Utilities.formatDate(new Date(), 'America/Guayaquil', 'yyyy-MM-dd');
    if (p.que === 'consulta' || p.que === 'venta' || p.que === 'cotizacion') {
      if (CANALES.indexOf(p.canal) < 0) throw new Error('canal no válido');
      var fila = {
        id_oportunidad: p.que === 'cotizacion' && /^C-[\d-]{6,20}$/.test(p.id || '') ? p.id
          : 'P-' + Utilities.formatDate(new Date(), 'America/Guayaquil', 'yyMMdd-HHmmss'),
        fecha_primer_contacto: hoy, canal_origen: p.canal, fuente_atribucion: 'anotado en el panel' + (ORIGENES.indexOf(p.origen) >= 0 ? ' · ' + p.origen.toLowerCase() : '')
          + (['Alta', 'Media', 'Baja'].indexOf(p.intencion) >= 0 ? ' · intención ' + p.intencion.toLowerCase() : ''),
        servicio: texto(p.servicio || '', 80), ciudad: texto(p.ciudad || '', 40), estado: 'prospecto'
      };
      if (p.que === 'venta') {
        var monto = Number(p.monto);
        if (!(monto > 0 && monto < 1000000)) throw new Error('monto no válido');
        fila.estado = 'ganado';
        fila.fecha_cierre = hoy;
        fila.monto_contratado_usd = monto;
      }
      if (p.que === 'cotizacion') {
        var cotizado = Number(p.monto);
        if (!(cotizado > 0 && cotizado < 1000000)) throw new Error('monto no válido');
        fila.estado = 'cotizado';
        fila.fecha_cotizacion = hoy;
        fila.monto_cotizado_usd = cotizado;
      }
      var hoja = libro.getSheetByName('Oportunidades'), cab = encabezados(hoja);
      var valores = cab.map(function (c) { return fila[c] === undefined ? '' : fila[c]; });
      var rango = hoja.getRange(hoja.getLastRow() + 1, 1, 1, cab.length);
      rango.setNumberFormats([cab.map(function (c) { return /^monto_/.test(c) ? '0.00' : '@'; })]);
      rango.setValues([valores]);
      return { ok: true };
    }
    if (p.que === 'seguimiento') {
      marcar(libro, 'Seguimientos', { nombre: p.nombre, motivo: p.motivo, estado: 'pendiente' }, 'estado', function () { return 'hecho'; });
      return { ok: true };
    }
    if (p.que === 'subido') {
      if (CANALES.indexOf(p.red) < 0) throw new Error('red no válida');
      marcar(libro, 'Programadas', { fecha: p.fecha, tema: p.tema }, 'subido', function (antes) {
        return antes.indexOf(p.red) >= 0 ? antes : (antes ? antes + ', ' : '') + p.red;
      });
      return { ok: true };
    }
    if (p.que === 'cobro') return crearCobro(libro, p, hoy);
    if (p.que === 'paso') return proximoPaso(libro, p);
    if (p.que === 'etapa') return moverEtapa(libro, p, hoy);
    if (p.que === 'editar') return editarRegistro(libro, p);
    if (p.que === 'eliminar') return eliminarRegistro(libro, p);
    throw new Error('no sé anotar eso');
  } finally {
    candado.releaseLock();
  }
}

// Suma al final las columnas que falten, para hojas creadas antes de esta versión.
function conColumnas(libro, pestana, columnas) {
  var hoja = libro.getSheetByName(pestana), cab = encabezados(hoja);
  columnas.forEach(function (c) {
    if (cab.indexOf(c) < 0) { cab.push(c); hoja.getRange(1, cab.length).setValue(c); }
  });
  return hoja;
}

// Primera fila que coincide: { n: número de fila en la hoja, v: valores por columna } o null.
function buscar(hoja, buscada) {
  var datos = hoja.getDataRange().getDisplayValues(), cab = datos[0];
  for (var i = 1; i < datos.length; i++) {
    var v = {};
    cab.forEach(function (c, j) { v[c] = datos[i][j]; });
    if (Object.keys(buscada).every(function (c) { return String(v[c]).trim() === String(buscada[c]).trim(); })) return { n: i + 1, v: v };
  }
  return null;
}

function escribir(hoja, n, cambios) {
  var cab = encabezados(hoja);
  Object.keys(cambios).forEach(function (c) {
    var celda = hoja.getRange(n, cab.indexOf(c) + 1);
    celda.setNumberFormat(/^monto_/.test(c) ? '0.00' : '@');
    celda.setValue(cambios[c]);
  });
}

function filaDe(libro, p, columnas) {
  var seg = p.tipo === 'seg';
  if (!seg && p.tipo !== 'op') throw new Error('registro no válido');
  if (seg ? !p.nombre : !p.id) throw new Error('falta a quién se refiere');
  var hoja = conColumnas(libro, seg ? 'Seguimientos' : 'Oportunidades', columnas);
  var fila = buscar(hoja, seg ? { nombre: p.nombre, motivo: p.motivo, estado: 'pendiente' } : { id_oportunidad: p.id });
  if (!fila) throw new Error('no encontré esa fila; puede que ya esté anotada');
  return { seg: seg, hoja: hoja, n: fila.n, v: fila.v };
}

function proximoPaso(libro, p) {
  var accion = texto(p.accion || '', 120), fecha = String(p.fecha || '');
  if (!accion) throw new Error('escribe el siguiente paso');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new Error('fecha no válida');
  var f = filaDe(libro, p, ['proxima_accion', 'proxima_fecha']);
  escribir(f.hoja, f.n, { proxima_accion: accion, proxima_fecha: fecha });
  return { ok: true };
}

var ETAPAS = { consulta: 'prospecto', cotizado: 'cotizado', ganado: 'ganado', perdido: 'perdido' };

function moverEtapa(libro, p, hoy) {
  var etapa = String(p.etapa);
  if (!ETAPAS.hasOwnProperty(etapa)) throw new Error('etapa no válida');
  var pideMonto = etapa === 'cotizado' || etapa === 'ganado', monto = Number(p.monto);
  if (pideMonto && !(monto > 0 && monto < 1000000)) throw new Error('monto no válido');
  var cambios = { estado: ETAPAS[etapa] };
  if (etapa === 'cotizado') { cambios.fecha_cotizacion = hoy; cambios.monto_cotizado_usd = monto; }
  if (etapa === 'ganado') { cambios.fecha_cierre = hoy; cambios.monto_contratado_usd = monto; }
  // Si deja de estar ganado, no puede seguir contando como venta.
  if (etapa !== 'ganado') { cambios.monto_contratado_usd = ''; cambios.fecha_cierre = ''; }
  if (etapa === 'perdido') { cambios.fecha_cierre = hoy; cambios.motivo_perdida = texto(p.razon || '', 120); }

  var f = filaDe(libro, p, p.tipo === 'seg' ? ['etapa', 'id_oportunidad'] : []);
  if (!f.seg) {
    escribir(f.hoja, f.n, cambios);
    return { ok: true };
  }
  // Un seguimiento con etapa deja su registro en Oportunidades, que es de donde salen las cifras.
  var ops = conColumnas(libro, 'Oportunidades', ['nombre']);
  var id = f.v.id_oportunidad || 'P-' + Utilities.formatDate(new Date(), 'America/Guayaquil', 'yyMMdd-HHmmss');
  var ya = buscar(ops, { id_oportunidad: id });
  if (!ya) {
    var n = ops.getLastRow() + 1;
    escribir(ops, n, { id_oportunidad: id, nombre: f.v.nombre, fecha_primer_contacto: f.v.fecha || hoy,
      canal_origen: f.v.canal, fuente_atribucion: 'anotado en el panel' });
    ya = { n: n };
  }
  escribir(ops, ya.n, cambios);
  var seguimiento = { etapa: etapa, id_oportunidad: id };
  if (etapa === 'ganado' || etapa === 'perdido') seguimiento.estado = 'hecho';
  escribir(f.hoja, f.n, seguimiento);
  return { ok: true };
}

// Clientes en seguimiento (seg), consultas y ventas (op) y clientes anteriores (cli).
function registro(libro, p, columnas) {
  if (p.tipo === 'cli') {
    if (!p.nombre) throw new Error('falta a quién se refiere');
    var hoja = conColumnas(libro, 'Contactos', columnas);
    var fila = buscar(hoja, { nombre: p.nombre, telefono: p.telefono || '' });
    if (!fila) throw new Error('no encontré ese cliente; puede que ya haya cambiado');
    return { hoja: hoja, n: fila.n, v: fila.v };
  }
  return filaDe(libro, p, columnas);
}

// Solo se cambian los campos permitidos de cada tipo, y solo los que llegan.
function editarRegistro(libro, p) {
  var nuevo = p.nuevo || {}, cambios = {}, f = registro(libro, p, p.tipo === 'op' ? ['nombre'] : []);
  var campos = { seg: { nombre: 80, motivo: 160, canal: 40, prioridad: 2 },
    op: { nombre: 80, canal_origen: 40, servicio: 80, ciudad: 40 }, cli: { nombre: 80, telefono: 20, correo: 120, ultimo_trabajo: 120 } }[p.tipo];
  Object.keys(campos).forEach(function (c) {
    if (nuevo[c] === undefined || String(nuevo[c]).trim() === String(f.v[c] || '').trim()) return;
    var v = String(nuevo[c]).trim();
    if ((c === 'canal' || c === 'canal_origen') && CANALES.indexOf(v) < 0) throw new Error('canal no válido');
    if (c === 'nombre' && !v && p.tipo !== 'op') throw new Error('el nombre no puede quedar vacío');
    if (c === 'motivo' && !v) throw new Error('el motivo no puede quedar vacío');
    cambios[c] = texto(v, campos[c]);
  });
  if (p.tipo === 'op') {
    ['monto_cotizado_usd', 'monto_contratado_usd'].forEach(function (c) {
      if (nuevo[c] === undefined || nuevo[c] === '') return;
      var m = Number(nuevo[c]);
      if (!(m > 0 && m < 1000000)) throw new Error('monto no válido');
      if (c === 'monto_contratado_usd' && f.v.estado !== 'ganado') throw new Error('solo una venta tiene monto contratado');
      cambios[c] = m;
    });
  }
  escribir(f.hoja, f.n, cambios);
  return { ok: true };
}

// Eliminar no borra la fila: la marca, deja de verse en el panel y se puede recuperar en la hoja.
function eliminarRegistro(libro, p) {
  var f = registro(libro, p, p.tipo === 'cli' ? ['eliminado'] : []);
  var hoy = Utilities.formatDate(new Date(), 'America/Guayaquil', 'yyyy-MM-dd');
  escribir(f.hoja, f.n, p.tipo === 'cli' ? { eliminado: hoy } : { estado: 'eliminado' });
  // La consulta que abrió ese seguimiento se va con él; una venta cerrada nunca.
  if (p.tipo === 'seg' && f.v.id_oportunidad) {
    var ops = libro.getSheetByName('Oportunidades'), op = buscar(ops, { id_oportunidad: f.v.id_oportunidad });
    if (op && op.v.estado !== 'ganado') escribir(ops, op.n, { estado: 'eliminado' });
  }
  return { ok: true };
}

// Link de pago con tarjeta (PayPhone, API Link). El token lo guarda el dueño en
// Configuración del proyecto > Propiedades del script: PAYPHONE_TOKEN (y PAYPHONE_STORE si PayPhone lo pide).
function crearCobro(libro, p, hoy) {
  var props = PropertiesService.getScriptProperties(), token = props.getProperty('PAYPHONE_TOKEN');
  if (!token) throw new Error('sin-token');
  var monto = Number(p.monto), concepto = texto(p.concepto || '', 90);
  if (!(monto >= 1 && monto <= 20000)) throw new Error('monto no válido');
  if (!concepto) throw new Error('escribe el concepto');
  var centavos = Math.round(monto * 100), id = 'F' + Utilities.formatDate(new Date(), 'America/Guayaquil', 'yyMMddHHmmss');
  // Fundiseños no cobra IVA: todo el valor va como base sin impuesto.
  var cuerpo = { amount: centavos, amountWithoutTax: centavos, currency: 'USD', clientTransactionId: id,
    reference: concepto, oneTime: true, expireIn: 72 };
  var tienda = props.getProperty('PAYPHONE_STORE');
  if (tienda) cuerpo.storeId = tienda;
  var r = UrlFetchApp.fetch('https://pay.payphonetodoesposible.com/api/Links', {
    method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify(cuerpo), muteHttpExceptions: true });
  var estado = r.getResponseCode(), url = '';
  try { url = JSON.parse(r.getContentText()); } catch (e) { url = r.getContentText(); }
  if (estado !== 200 || typeof url !== 'string' || !/^https:\/\/[^\s"<>]+$/.test(url)) {
    throw new Error('PayPhone no creó el link (respuesta ' + estado + ')');
  }
  var hoja = libro.getSheetByName('LinksPago') || libro.insertSheet('LinksPago');
  if (hoja.getLastRow() === 0) hoja.getRange(1, 1, 1, 6).setValues([['fecha', 'id', 'nombre', 'concepto', 'monto_usd', 'link']]);
  var fila = hoja.getRange(hoja.getLastRow() + 1, 1, 1, 6);
  fila.setNumberFormats([['@', '@', '@', '@', '0.00', '@']]);
  fila.setValues([[hoy, id, texto(p.nombre || '', 80), concepto, monto, url]]);
  return { ok: true, url: url };
}

function encabezados(hoja) {
  return hoja.getRange(1, 1, 1, hoja.getLastColumn()).getDisplayValues()[0];
}

function marcar(libro, pestana, buscada, columna, valor) {
  var hoja = libro.getSheetByName(pestana), datos = hoja.getDataRange().getDisplayValues(), cab = datos[0];
  var col = cab.indexOf(columna);
  if (col < 0) throw new Error('falta la columna ' + columna);
  for (var i = 1; i < datos.length; i++) {
    var igual = Object.keys(buscada).every(function (c) {
      return String(datos[i][cab.indexOf(c)]).trim() === String(buscada[c]).trim();
    });
    if (igual) {
      hoja.getRange(i + 1, col + 1).setNumberFormat('@').setValue(valor(datos[i][col]));
      return;
    }
  }
  throw new Error('no encontré esa fila; puede que ya esté anotada');
}
