#!/usr/bin/env python3
"""Lee la hoja «Panel Fundiseños», arma el panel y lo deja cifrado en sitio/index.html.

Corre en GitHub Actions. Secretos: GOOGLE_SA_KEY y CLAVE_PANEL.
El repositorio y sus registros son públicos: nunca imprimir datos de la hoja.
Prueba local: python3 generar.py --xlsx "ruta.xlsx"  (con CLAVE_PANEL en el entorno).
"""
import base64, datetime as dt, hashlib, hmac, html, json, os, re, subprocess, sys, time
from pathlib import Path

HOJA = "1B-lt40hvFTuI0gmu4_NUDmQgJ1mSiJTsI16IEnmsc70"
PESTANAS = ["Seguimientos", "Contactos", "Oportunidades", "Tareas", "Programadas", "Redes"]
# La sal es fija para que cada equipo siga recordando la clave entre publicaciones.
SAL = bytes.fromhex("95f0b9d0dbc6987e380de763924dfccf")
VUELTAS = 600000
META_MENSUAL, PRIMERA_META = 10000, 3000
GUAYAQUIL = dt.timezone(dt.timedelta(hours=-5))


def a_dicts(filas):
    if not filas:
        return []
    cab = [str(c or "").strip() for c in filas[0]]
    out = []
    for f in filas[1:]:
        f = [str(c if c is not None else "").strip() for c in f]
        if any(f):
            out.append(dict(zip(cab, f + [""] * (len(cab) - len(f)))))
    return out


def leer_hoja():
    from google.oauth2 import service_account
    from google.auth.transport.requests import AuthorizedSession
    cred = service_account.Credentials.from_service_account_info(
        json.loads(os.environ["GOOGLE_SA_KEY"]),
        scopes=["https://www.googleapis.com/auth/spreadsheets.readonly"])
    sesion = AuthorizedSession(cred)
    for intento in range(5):
        r = sesion.get(
            f"https://sheets.googleapis.com/v4/spreadsheets/{HOJA}/values:batchGet",
            params=[("ranges", p) for p in PESTANAS], timeout=60)
        if r.status_code not in (429, 500, 502, 503, 504):
            break
        time.sleep(10 * (intento + 1))
    if r.status_code != 200:
        raise SystemExit(f"Google respondió {r.status_code} al leer la hoja")
    return {p: a_dicts(v.get("values", [])) for p, v in zip(PESTANAS, r.json()["valueRanges"])}


def leer_xlsx(ruta):
    from openpyxl import load_workbook
    wb = load_workbook(ruta, read_only=True)
    return {p: a_dicts([list(f) for f in wb[p].iter_rows(values_only=True)]) for p in PESTANAS}


def e(x):
    return html.escape(str(x), quote=True)


def numero(x):
    t = re.sub(r"[^\d.,]", "", x or "")
    if re.search(r",\d{1,2}$", t):
        t = t.replace(".", "").replace(",", ".")
    try:
        return float(t.replace(",", ""))
    except ValueError:
        return 0.0


def whatsapp(tel):
    d = re.sub(r"\D", "", tel or "")
    if len(d) == 10 and d.startswith("09"):
        d = "593" + d[1:]
    if not 10 <= len(d) <= 15:
        return e(tel)
    return f'<a href="https://wa.me/{d}" rel="noreferrer">WhatsApp</a>'


def tabla(cab, filas, vacio="Nada por ahora."):
    if not filas:
        return f"<p class='g'>{e(vacio)}</p>"
    h = "".join(f"<th>{e(c)}</th>" for c in cab)
    b = "".join("<tr>" + "".join(f"<td>{c}</td>" for c in f) + "</tr>" for f in filas)
    return f"<div class='sc'><table><tr>{h}</tr>{b}</table></div>"


def barra(titulo, valor, meta):
    p = min(100, round(100 * valor / meta)) if meta else 0
    return (f"<p><b>USD {valor:,.0f}</b> de USD {meta:,.0f} · {e(titulo)}</p>"
            f"<div class='bar'><i style='width:{p}%'></i></div>")


def pintar(d, ahora):
    seg = sorted((r for r in d["Seguimientos"] if r.get("estado", "").lower() == "pendiente"),
                 key=lambda r: r.get("prioridad", ""))
    telefonos = {r.get("nombre", "").lower(): r.get("telefono", "") for r in d["Contactos"]}
    antiguos = sorted((r for r in d["Contactos"]
                       if not r.get("fecha_contacto") and r.get("no_contactar", "").lower() not in ("si", "sí", "x", "1")),
                      key=lambda r: r.get("prioridad", ""))
    ops = d["Oportunidades"]
    cotizadas = [r for r in ops if r.get("fecha_cotizacion")]
    ganadas = [r for r in ops if numero(r.get("monto_contratado_usd"))]
    mes = ahora.strftime("%Y-%m")
    del_mes = sum(numero(r.get("monto_contratado_usd")) for r in ops if r.get("fecha_cierre", "").startswith(mes))
    desde_inicio = sum(numero(r.get("monto_contratado_usd")) for r in ops
                       if "2026-12-24" <= r.get("fecha_cierre", "") <= "2027-01-23")
    origen = {}
    for r in ops:
        k = r.get("canal_origen") or "sin dato"
        origen[k] = origen.get(k, 0) + 1

    def enlace_seg(r):
        if r.get("canal", "").lower() == "whatsapp":
            return whatsapp(telefonos.get(r.get("nombre", "").lower(), "")) or '<a href="https://web.whatsapp.com/" rel="noreferrer">WhatsApp</a>'
        return '<a href="https://www.instagram.com/direct/inbox/" rel="noreferrer">Instagram</a>'

    tarjetas = [("Seguimientos", len(seg), "pendientes"), ("Por contactar", len(antiguos), "clientes anteriores"),
                ("Oportunidades", len(ops), f"{len(cotizadas)} cotizadas"), ("Contratado", f"USD {del_mes:,.0f}", "este mes")]
    k = "".join(f"<div class='card'><small>{e(a)}</small><b>{e(b)}</b><small>{e(c)}</small></div>" for a, b, c in tarjetas)

    def bloque(titulo, cuerpo):
        return f"<section class='card'><h2>{e(titulo)}</h2>{cuerpo}</section>"

    partes = [
        f"<h1>Centro de control Fundiseños</h1><p class='g'>Actualizado {ahora:%d/%m/%Y %H:%M} · desde la hoja</p>",
        f"<div class='kpi'>{k}</div>",
        bloque(f"Seguimientos pendientes ({len(seg)})", tabla(
            ["Quién", "Qué falta", "Desde", "Abrir"],
            [[e(r.get("nombre", "")), e(r.get("motivo", "")), e(r.get("fecha", "")), enlace_seg(r)] for r in seg])),
        bloque("Meta del mes", barra("este mes, meta mensual", del_mes, META_MENSUAL)
               + barra("del 24/12 al 23/01, primera meta", desde_inicio, PRIMERA_META)
               + "<p class='g'>Contratado no es cobrado.</p>"),
        bloque("Embudo", tabla(["Paso", "Casos"], [["Consultas", len(ops)],
               ["Cotizados", len(cotizadas)], ["Ganados", len(ganadas)]])),
        bloque("Origen de las consultas", tabla(["Canal", "Casos"], [[e(a), b] for a, b in sorted(origen.items(), key=lambda x: -x[1])],
               "Todavía no hay consultas anotadas.")),
        bloque(f"Clientes anteriores por contactar ({len(antiguos)})", tabla(
            ["Nombre", "Último trabajo", "Próxima acción", "Abrir"],
            [[e(r.get("nombre", "")), e(r.get("ultimo_trabajo", "")), e(r.get("proxima_accion", "")),
              whatsapp(r.get("telefono", ""))] for r in antiguos])),
        bloque("Tareas", tabla(["#", "Tarea", "Dónde", "Por qué"],
               [[e(r.get(c, "")) for c in ("orden", "tarea", "donde", "motivo")] for r in d["Tareas"]])),
        bloque("Publicaciones programadas", tabla(["Fecha", "Hora", "Redes", "Tema"],
               [[e(r.get(c, "")) for c in ("fecha", "hora", "redes", "tema")] for r in d["Programadas"]])),
        bloque("Redes (anotado en la hoja)", tabla(["Indicador", "Valor"],
               [[e(r.get("indicador", "")), e(r.get("valor", ""))] for r in d["Redes"]])),
        "<button onclick=\"localStorage.removeItem('cc');location.reload()\">Olvidar este equipo</button>",
    ]
    css = ("body{margin:0;padding:16px;background:#0b131f;color:#F4F2EC;font:15px system-ui}main{max-width:960px;margin:auto}"
           ".kpi{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}"
           ".card{background:#132033;border:1px solid #24364f;border-radius:12px;padding:14px;margin:10px 0}"
           ".kpi .card b{display:block;font-size:26px}.g,small{color:#9fb0c6}a{color:#34d399}h1{font-size:22px}h2{font-size:15px}"
           ".sc{overflow-x:auto}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:7px;border-bottom:1px solid #24364f;vertical-align:top}"
           ".bar{height:8px;background:#24364f;border-radius:8px}.bar i{display:block;height:8px;background:#0FA97A;border-radius:8px}"
           "button{display:block;margin:20px auto;padding:10px 16px;border-radius:10px;border:1px solid #888;background:none;color:inherit;font:inherit}")
    return ('<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<meta name="robots" content="noindex,nofollow"><title>Centro de control Fundiseños</title><style>{css}</style>'
            f"<body><main>{''.join(partes)}</main></body></html>")


PUERTA = """<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Centro de control</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px system-ui;background:#0b131f;color:#F4F2EC}
form{display:grid;gap:10px;width:min(320px,90vw)}input,button{padding:12px;border-radius:10px;border:1px solid #24364f;font:inherit}
button{background:#0FA97A;color:#fff;border:0;font-weight:600}small{color:#fb923c;min-height:1em}</style>
<body><form id="f"><h1>Centro de control</h1><input id="c" type="password" placeholder="Clave" autocomplete="current-password" autofocus required>
<button>Entrar</button><p style="margin:0;opacity:.7;font-size:12px">Este equipo recordará la clave. Úsalo solo en tus equipos.</p><small id="m"></small></form>
<script>
var D=__DATOS__;
function b(s){return Uint8Array.from(atob(s),function(c){return c.charCodeAt(0)})}
async function derivar(clave){var k=await crypto.subtle.importKey('raw',new TextEncoder().encode(clave),'PBKDF2',false,['deriveBits']);
return new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:b(D.sal),iterations:D.vueltas},k,512))}
async function abrir(bits){var mk=await crypto.subtle.importKey('raw',bits.slice(32),{name:'HMAC',hash:'SHA-256'},false,['verify']);
var iv=b(D.iv),ct=b(D.ct),todo=new Uint8Array(iv.length+ct.length);todo.set(iv);todo.set(ct,iv.length);
if(!await crypto.subtle.verify('HMAC',mk,b(D.mac),todo))throw 0;
var ak=await crypto.subtle.importKey('raw',bits.slice(0,32),'AES-CBC',false,['decrypt']);
var html=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-CBC',iv:iv},ak,ct));
localStorage.setItem('cc',btoa(String.fromCharCode.apply(null,bits)));document.open();document.write(html);document.close()}
document.getElementById('f').onsubmit=async function(ev){ev.preventDefault();var m=document.getElementById('m');m.textContent='Abriendo…';
try{await abrir(await derivar(document.getElementById('c').value))}catch(x){m.textContent='Clave incorrecta'}};
addEventListener('load',function(){setTimeout(function(){var g=localStorage.getItem('cc');if(g)abrir(b(g)).catch(function(){localStorage.removeItem('cc')})},0)});
</script></body></html>"""


def cifrar(texto, clave):
    bits = hashlib.pbkdf2_hmac("sha256", clave.encode(), SAL, VUELTAS, 64)
    iv = os.urandom(16)
    ct = subprocess.run(["openssl", "enc", "-aes-256-cbc", "-K", bits[:32].hex(), "-iv", iv.hex()],
                        input=texto.encode(), capture_output=True, check=True).stdout
    b64 = lambda x: base64.b64encode(x).decode()
    datos = dict(sal=b64(SAL), iv=b64(iv), ct=b64(ct),
                 mac=b64(hmac.new(bits[32:], iv + ct, hashlib.sha256).digest()), vueltas=VUELTAS)
    return PUERTA.replace("__DATOS__", json.dumps(datos))


def main():
    clave = os.environ.get("CLAVE_PANEL", "").strip()
    if len(clave) < 12:
        raise SystemExit("CLAVE_PANEL falta o tiene menos de 12 caracteres")
    d = leer_xlsx(sys.argv[2]) if sys.argv[1:2] == ["--xlsx"] else leer_hoja()
    sitio = Path("sitio")
    sitio.mkdir(exist_ok=True)
    (sitio / "index.html").write_text(cifrar(pintar(d, dt.datetime.now(GUAYAQUIL)), clave), encoding="utf-8")
    print("Panel cifrado:", ", ".join(f"{p} {len(v)}" for p, v in d.items()))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as err:  # sin detalle: el registro es público
        raise SystemExit(f"Falló: {type(err).__name__}")
