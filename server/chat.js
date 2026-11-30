// ============================================================
// DATA Patrimonio — live chat assistant (POST /api/chat)
// Answers ONLY from a curated knowledge base built from the site's own
// approved copy (public/i18n.js: how-it-works, the purchase model, the
// quality gate, storage/insurance, the valuation disclaimer, the
// agreement draft).
// Anything outside the base gets a plain "I don't know" + a hand-off to
// WhatsApp / email. It never invents numbers, terms or promises:
// valuations are preliminary, there is no upfront payment and no
// guaranteed sale, and no deals have been closed yet.
// ============================================================

const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// Each topic: keyword stems (matched against the normalized message in
// either language), then the answer in each language. Order matters:
// the first topic with a keyword hit wins, so specific topics come first.
const KB = [
  {
    // Returning sellers (Tyler fix, Nov 29 2026): a seller who already
    // submitted must be told how to check their EXISTING folio — never
    // pushed into a new valuation. First in the list so "folio" hits
    // win over the generic contact/valuation topics below.
    topic: "folio_status",
    keys: ["folio", "mi folio", "my folio", "check my submission", "revisar mi envio", "consultar mi", "ya envie", "ya firme", "already submitted", "i already signed", "estado de mi envio", "status of my submission", "seguimiento", "track my", "numero de folio", "folio number"],
    en: "Already submitted? You do not need a new valuation. Your folio number (it looks like DP-2026-0001) is on the confirmation you saw right after signing. To check your existing submission, tap «Continue on WhatsApp» or «Send by email» below and give our team your folio number — they will pull up your submission securely and update you. For your security, folio details are not shown in this chat.",
    es: "¿Ya enviaste tu información? No necesitas una valoración nueva. Tu número de folio (se ve como DP-2026-0001) está en la confirmación que viste justo después de firmar. Para revisar tu envío existente, toca «Seguir por WhatsApp» o «Enviar por email» aquí abajo y dale tu número de folio a nuestro equipo — ellos localizan tu envío de forma segura y te dan el estado. Por tu seguridad, los detalles del folio no se muestran en este chat.",
  },
  {
    topic: "deals_status",
    keys: ["han cerrado", "ya vendieron", "han vendido", "cuantos clientes", "cuantos tratos", "tratos cerrados", "deals closed", "have you closed", "have you sold", "how many clients", "success stories", "casos de exito"],
    en: "Honest answer: we are launching now and we have not closed any deals yet. That is exactly why every number on this page is labeled a preliminary estimate, and why payment only happens after the quality gate described in the agreement is complete.",
    es: "Respuesta honesta: estamos lanzando ahora y todavía no hemos cerrado ningún trato. Por eso cada número de esta página está marcado como estimado preliminar, y el pago solo se hace cuando se completa la puerta de calidad descrita en el acuerdo.",
  },
  {
    topic: "compra_directa",
    keys: ["compra directa", "compran", "direct purchase", "buy my data", "buy outright", "sell a copy", "vender una copia", "vendo una copia"],
    en: "Direct purchase: you sell us a copy of your data and you always keep your own copy. We receive full rights to the delivered copy, including the right to resell it, license it and use it to train AI models. Payment is one-time and is made only after your sample and full delivery pass verification against the signed manifest and the full delivery is approved. Signing on this site records your intent — the agreement itself is executed in DocuSign.",
    es: "Compra directa: nos vendes una copia de tus datos y tú siempre conservas tu propia copia. Nosotros recibimos todos los derechos sobre la copia entregada, incluidos revenderla, licenciarla y usarla para entrenar modelos de AI. El pago es único y se hace solo cuando tu muestra y la entrega completa pasan la verificación contra el manifiesto firmado y la entrega completa es aprobada. Firmar en este sitio registra tu intención — el acuerdo en sí se ejecuta en DocuSign.",
  },
  {
    topic: "licencia",
    keys: ["licencia", "license", "licence", "65%", "65 %", "sesenta y cinco"],
    en: "There is no license track. The only way to sell is Direct purchase: we buy a copy of your data outright, with exclusivity, and you always keep your own copy. Payment is one-time — there is no revenue share and no percentage of future sales — and it is made only after your sample and full delivery pass verification against the signed manifest and the delivery is approved. There is no upfront payment.",
    es: "No existe la modalidad de licencia. La única forma de vender es la Compra directa: compramos una copia de tus datos de forma directa, con exclusividad, y tú siempre conservas tu propia copia. El pago es único — no hay reparto de ingresos ni porcentaje de ventas futuras — y se hace solo cuando tu muestra y la entrega completa pasan la verificación contra el manifiesto firmado y la entrega es aprobada. Sin pago por adelantado.",
  },
  {
    topic: "payment",
    keys: ["cuando pagan", "cuando me pagan", "cuando recibo", "when do i get paid", "when do you pay", "how do i get paid", "como me pagan", "pago por adelantado", "upfront"],
    en: "Payment timing: payment is released when your delivery is verified and approved — your sample and full delivery are checked against the signed manifest first. There is never an upfront payment before the quality gate is complete.",
    es: "Tiempos de pago: el pago se libera cuando tu entrega está verificada y aprobada: primero se revisan tu muestra y la entrega completa contra el manifiesto firmado. Sin pago por adelantado: el pago llega solo al completarse la puerta de calidad.",
  },
  {
    topic: "company_intro",
    keys: ["quienes son ustedes", "who are you guys", "sobre su empresa", "about your company", "que es data patrimonio", "what is data patrimonio", "que es data is money", "what is data is money"],
    en: "We are DATA Patrimonio — Data Is Money. We buy complete copies of real companies' business data, outright and with exclusivity, because AI and robotics companies need real-world records — invoices, photos, payroll, contracts, years of actual work — to learn from. Sellers keep their own copy and keep running their business exactly as before.",
    es: "Somos DATA Patrimonio — Data Is Money. Compramos copias completas de los datos de empresas reales, de forma directa y con exclusividad, porque las empresas de AI y robótica necesitan registros del mundo real — facturas, fotos, nómina, contratos, años de trabajo real — para aprender de ellos. Los vendedores conservan su propia copia y siguen operando su negocio exactamente como antes.",
  },
  {
    topic: "what_is_data",
    keys: ["what is data", "que es data", "que son los datos", "what counts as data", "que cuenta como datos", "a que se refieren con datos", "que significa data", "what do you mean by data"],
    en: "By 'data' we mean the records your company creates just by working: photos and videos of jobs, invoices, quotes, payroll, contracts, emails, customer and job records — the stuff sitting in your drives, phones, inboxes and filing cabinets. Years of that real-world experience is exactly what AI companies need, and it is what we buy a copy of.",
    es: "Por «datos» nos referimos a los registros que tu empresa crea con solo trabajar: fotos y videos de trabajos, facturas, cotizaciones, nómina, contratos, correos, registros de clientes y de trabajos — lo que está guardado en tus discos, teléfonos, bandejas de entrada y archiveros. Años de esa experiencia real es justo lo que necesitan las empresas de AI, y es de lo que compramos una copia.",
  },
  {
    topic: "data_types",
    keys: ["what kind of data", "que tipo de datos", "what records do you", "que registros buscan", "invoices", "facturas", "payroll", "nomina", "emails count", "los correos cuentan", "tipos de registros"],
    en: "The kinds of records that count: invoices and quotes, payroll and employee records, contracts, emails, customer lists and job records, photos and video, spreadsheets and accounting exports. It does not have to be organized or digital-perfect — part of our review is going through what you actually have, in whatever form it is in.",
    es: "Los tipos de registros que cuentan: facturas y cotizaciones, nómina y registros de empleados, contratos, correos, listas de clientes y registros de trabajos, fotos y video, hojas de cálculo y exportaciones de contabilidad. No tiene que estar organizado ni perfecto en digital: parte de nuestra revisión es repasar lo que realmente tienes, en la forma en que esté.",
  },
  {
    topic: "photos_video",
    keys: ["do photos count", "las fotos cuentan", "photos", "fotos", "videos", "pictures", "imagenes"],
    en: "Yes — photos and videos count. Job-site photos, before-and-after pictures, walkthrough videos and the photos on work phones are real records of how work gets done, and they are part of what makes a company's data useful for AI and robotics training. They are included in the copy you sell, like any other record.",
    es: "Sí: las fotos y los videos cuentan. Fotos de obra, fotos de antes y después, videos de recorrido y las fotos en los teléfonos de trabajo son registros reales de cómo se hace el trabajo, y son parte de lo que hace útiles los datos de una empresa para entrenar AI y robótica. Se incluyen en la copia que vendes, como cualquier otro registro.",
  },
  {
    topic: "value_factors",
    keys: ["what makes data valuable", "que hace que los datos valgan", "worth more", "valga mas", "valgan mas", "drives the value", "impulsa el valor", "more valuable", "mas valiosos", "mas valor"],
    en: "What tends to make data worth more, in plain terms: variety (several kinds of records, not just one), depth (more years of records), volume of real work behind it (more jobs, more employees producing records), photos and video alongside the paperwork, and records that keep growing. What the screening gives you is an up-to estimate from your company size; the real number only comes after we review what you actually have — nobody can honestly price it before that review.",
    es: "Lo que tiende a hacer que los datos valgan más, en lenguaje simple: variedad (varios tipos de registros, no solo uno), profundidad (más años de registros), volumen de trabajo real detrás (más trabajos, más empleados produciendo registros), fotos y video junto al papeleo, y registros que siguen creciendo. La evaluación te da un estimado «hasta» según el tamaño de tu empresa; el número real solo sale después de revisar lo que realmente tienes: nadie puede ponerle precio honestamente antes de esa revisión.",
  },
  {
    topic: "ladder",
    keys: ["how much could", "cuanto podria", "hasta cuanto", "up to how much", "maximo", "maximum", "ladder", "tabla publicada", "por tamano de empresa"],
    en: "The published up-to estimates, by company size: under 20 employees, up to $10K; 20–50 employees, up to $45K; 51–150 employees, up to $200K; 151–500 employees, up to $900K; over 500 employees, up to $4M. Where a range is shown on the homepage there is a $40K floor. These are ceilings from the screening, not promises — the final price is set only after the review and verification of your data.",
    es: "Los estimados «hasta» publicados, por tamaño de empresa: menos de 20 empleados, hasta $10K; 20–50 empleados, hasta $45K; 51–150 empleados, hasta $200K; 151–500 empleados, hasta $900K; más de 500 empleados, hasta $4M. Donde se muestra un rango en la página principal hay un piso de $40K. Son techos de la evaluación, no promesas: el precio final se fija solo después de la revisión y verificación de tus datos.",
  },
  {
    topic: "valuation",
    keys: ["cuanto vale", "cuanto valen", "cuanto pagan por", "valoracion", "valuacion", "estimado", "cuanto cuesta", "how much is", "how much are", "how much do you pay", "valuation", "estimate", "what is my data worth", "worth"],
    en: "The valuation on this page takes about 2 minutes: a base from your revenue band, adjusted by years of records, employees, record types, format and whether the data keeps growing. The result is a preliminary estimate only — the final price is confirmed once we verify your documentation and a sample of your data. Use the «Value my data» window to get your range.",
    es: "La valoración de esta página toma unos 2 minutos: una base por tu banda de ingresos, ajustada por años de registros, empleados, tipos de registro, formato y si los datos siguen creciendo. El resultado es solo un estimado preliminar: el precio final se confirma cuando verifiquemos tu documentación y una muestra de tus datos. Usa la ventana «Valúa tus datos» para obtener tu rango.",
  },
  {
    topic: "quality_gate",
    keys: ["verificacion", "verifican", "muestra", "puerta de calidad", "manifiesto", "verification", "verify", "sample", "quality gate", "manifest", "clawback", "devolucion"],
    en: "The quality gate: before any firm number, you sign a manifest declaring the data is yours and accurate. You then upload a small sample through a secure link and we compare it with the manifest — record count, format, fields, accuracy. If the sample does not match, there is no deal. If a defect is found after payment, the affected amount is returned.",
    es: "La puerta de calidad: antes de cualquier número firme, firmas un manifiesto declarando que los datos son tuyos y exactos. Luego subes una muestra pequeña por un enlace seguro y la comparamos con el manifiesto: conteo de registros, formato, campos, exactitud. Si la muestra no coincide, no hay trato. Si se encuentra un defecto después del pago, se devuelve el monto afectado.",
  },
  {
    topic: "security",
    keys: ["seguridad", "boveda", "vault", "seguro", "insurance", "donde guardan", "almacenamiento", "storage", "secure", "security", "offline", "fuera de linea"],
    en: "Security and storage: delivered data is stored in an offline vault with logged access. The Company carries the risk of loss while it holds the data and maintains insurance for it. Buyers never receive the master copy — viewing happens through separate, controlled copies under the terms you signed.",
    es: "Seguridad y almacenamiento: los datos entregados se guardan en una bóveda fuera de línea con acceso registrado. La Compañía carga con el riesgo de pérdida mientras tiene los datos y mantiene un seguro para ello. Los compradores nunca reciben la copia maestra: la revisión se hace con copias separadas y controladas, bajo las condiciones que firmaste.",
  },
  {
    topic: "privacy",
    keys: ["privacidad", "datos personales", "privacy", "personal data", "personal information", "seguro social", "social security", "tarjetas de mis clientes"],
    en: "Privacy: before delivery, you remove or flag your customers' personal identifiers (Social Security, card and bank numbers, health information). We remove any that remain before any sale or license.",
    es: "Privacidad: antes de entregar, tú quitas o marcas los identificadores personales de tus clientes (Seguro Social, números de tarjeta y de banco, información de salud). Nosotros eliminamos los que queden antes de cualquier venta o licencia.",
  },
  {
    topic: "keep_copy",
    keys: ["me quedo con", "mi copia", "pierdo mis datos", "keep my", "my own copy", "lose my data", "sigo usando", "keep using"],
    en: "You always keep your own copy of your data and may keep using it in your business. We only ever receive a copy.",
    es: "Tú siempre conservas tu propia copia de tus datos y puedes seguir usándola en tu negocio. Nosotros solo recibimos una copia.",
  },
  {
    topic: "how",
    keys: ["como funciona", "como es el proceso", "que pasos", "how does it work", "how it works", "what are the steps", "process", "como empiezo", "how do i start", "como empezar", "can you explain", "explain it", "explain how", "explain the process", "how does everything work", "how everything works", "how does this work", "how does selling", "selling my data work", "how does the process work", "tell me how it works", "explicame", "explicar como funciona", "como funciona todo"],
    en: "Here is how it works. Your data is everything your company has produced just by working — the emails, the invoices, the pictures and videos, the payroll, the contracts, all of it. You connect or upload it through a secure link; it goes through a scan and a quality review and into our secure cloud vault. We buy a copy of it outright — full rights, not a license — so it can be used to teach AI and robotics technology, and you always keep your own copy and keep running your business exactly as before. In 6 steps: 1) Value your data in 2 minutes on the screening page. 2) Sign a short, clear purchase agreement. 3) Upload a sample through a secure link. 4) We verify the sample matches what you declared. 5) We pay you. 6) Your full data is transferred and kept in the secure vault under the terms you signed.",
    es: "Así es como funciona. Tus datos son todo lo que tu empresa ha producido con solo trabajar: los correos, las facturas, las fotos y videos, la nómina, los contratos, todo. Los conectas o los subes por un enlace seguro; pasan por un escaneo y una revisión de calidad y entran a nuestra bóveda segura en la nube. Compramos una copia de forma directa — derechos completos, no una licencia — para que pueda usarse para enseñar a la tecnología de AI y robótica, y tú siempre conservas tu propia copia y sigues operando tu negocio exactamente como antes. En 6 pasos: 1) Valora tus datos en 2 minutos en la página de evaluación. 2) Firmas un acuerdo de compra corto y claro. 3) Subes una muestra por un enlace seguro. 4) Verificamos que la muestra coincide con lo declarado. 5) Te pagamos. 6) Tus datos completos se transfieren y se guardan en la bóveda segura bajo las condiciones que firmaste.",
  },
  {
    topic: "buyers",
    keys: ["quien compra", "compradores", "empresas de ai", "who buys", "buyers", "ai companies", "para que usan", "what is it used for", "entrenar", "robot", "robotica", "robotics"],
    en: "AI companies need the real-world experience of companies like yours — invoices, quotes, contracts and emails from years of work — including to train artificial-intelligence models. That use is disclosed in the agreement before you sign, in plain language.",
    es: "Las empresas de AI necesitan la experiencia real de empresas como la tuya — facturas, cotizaciones, contratos y correos de años de trabajo — incluso para entrenar modelos de inteligencia artificial. Ese uso está divulgado en el acuerdo antes de que firmes, en lenguaje claro.",
  },
  {
    topic: "timeline",
    keys: ["how long", "cuanto tiempo", "cuanto tarda", "cuanto dura", "timeline", "plazos", "when will i know", "cuando sabre"],
    en: "Honest answer on timing: we do not know how long your case will take until we go through your data. The screening itself takes about 2 minutes; after that, the review depends on how much data you have and how it is stored. Anyone who promises you a fixed date before seeing your data is guessing — we would rather tell you plainly that the timeline comes out of the review.",
    es: "Respuesta honesta sobre tiempos: no sabemos cuánto tomará tu caso hasta repasar tus datos. La evaluación en sí toma unos 2 minutos; después, la revisión depende de cuántos datos tengas y cómo estén guardados. Quien te prometa una fecha fija antes de ver tus datos está adivinando: preferimos decirte claramente que el plazo sale de la revisión.",
  },
  {
    topic: "loan",
    keys: ["is this a loan", "es un prestamo", "loan", "prestamo", "pay it back", "devolver el dinero", "debt", "deuda", "financiamiento"],
    en: "No — this is not a loan and it is not financing. We buy a copy of your data, the same way someone buys any asset: one purchase, one payment after verification, and nothing for you to pay back. There is no debt, no interest and no monthly payment.",
    es: "No: esto no es un préstamo ni un financiamiento. Compramos una copia de tus datos, igual que se compra cualquier activo: una compra, un pago después de la verificación, y nada que tengas que devolver. No hay deuda, ni intereses, ni pagos mensuales.",
  },
  {
    topic: "brokers",
    keys: ["broker", "corredor", "intermediario", "middleman"],
    en: "We only deal direct. We do not work through brokers, introducers or middlemen — if someone claims they can get you a better deal with us for a cut, that is not us. Talk to us directly here, on WhatsApp or by email and the conversation is between you and our team.",
    es: "Solo tratamos directo. No trabajamos por medio de corredores, presentadores ni intermediarios: si alguien dice que puede conseguirte un mejor trato con nosotros a cambio de una parte, no somos nosotros. Habla con nosotros directamente aquí, por WhatsApp o por email, y la conversación es entre tú y nuestro equipo.",
  },
  {
    topic: "exclusivity",
    keys: ["exclusividad", "exclusivity", "exclusive", "exclusivo", "sell the same", "vender la misma copia", "sell to another", "vender a otro"],
    en: "Exclusivity means the copy you sell us is ours alone: you cannot sell that same data copy to another buyer. Your own copy stays yours — you keep it, keep using it in your business, and nothing about your day-to-day changes. What you are selling is the right for us, and only us, to use and resell that delivered copy.",
    es: "Exclusividad significa que la copia que nos vendes es solo nuestra: no puedes vender esa misma copia de datos a otro comprador. Tu propia copia sigue siendo tuya: la conservas, la sigues usando en tu negocio y nada de tu día a día cambia. Lo que vendes es el derecho de que nosotros, y solo nosotros, usemos y revendamos esa copia entregada.",
  },
  {
    topic: "guarantee",
    keys: ["guaranteed", "garantizado", "garantizan", "promise me", "me prometen", "precio final", "final price"],
    en: "No, and be careful with anyone who does promise that. The screening number is a preliminary up-to estimate, not a final price, and a sale only happens if your data passes the quality gate. What we can tell you honestly: starting the process costs you nothing, and you decide at every step whether to continue.",
    es: "No, y ten cuidado con quien sí te lo prometa. El número de la evaluación es un estimado preliminar «hasta», no un precio final, y la venta solo ocurre si tus datos pasan la puerta de calidad. Lo que sí te decimos con honestidad: empezar el proceso no te cuesta nada, y tú decides en cada paso si continúas.",
  },
  {
    topic: "agreement",
    keys: ["agreement", "acuerdo", "contrato", "contract", "docusign", "what do i sign", "que es lo que firmo", "purchase paper", "divulgacion"],
    en: "The purchase paper is a full-disclosure agreement: it says in plain language what data you are selling a copy of, that you keep your own copy, what we may do with our copy (including AI training and resale), and that payment comes after your sample and full delivery pass verification against the signed manifest. You read everything before signing; signing on this site records your intent, and the agreement itself is executed in DocuSign.",
    es: "El documento de compra es un acuerdo de divulgación completa: dice en lenguaje claro de qué datos vendes una copia, que conservas tu propia copia, qué podemos hacer con nuestra copia (incluido entrenamiento de AI y reventa), y que el pago llega después de que tu muestra y tu entrega completa pasen la verificación contra el manifiesto firmado. Lees todo antes de firmar; firmar en este sitio registra tu intención, y el acuerdo en sí se ejecuta en DocuSign.",
  },
  {
    topic: "upload",
    keys: ["upload", "subir mis datos", "como subo", "how do i send", "enviar mis datos", "google drive", "dropbox", "cloud connect", "conexion a la nube", "enlace de subida"],
    en: "Getting your data to us is built to be simple: after the screening and the agreement, we give you a secure upload link, or a one-link connection to your Google Drive or Dropbox, and your files come straight to us — you do not have to reorganize anything first. We go through what arrives, and if something is missing we tell you exactly what it is.",
    es: "Entregarnos tus datos está hecho para ser simple: después de la evaluación y el acuerdo, te damos un enlace seguro de subida, o una conexión de un enlace a tu Google Drive o Dropbox, y tus archivos llegan directo a nosotros: no tienes que reorganizar nada antes. Revisamos lo que llega, y si falta algo te decimos exactamente qué es.",
  },
  {
    topic: "screening",
    keys: ["screening", "evaluacion", "what is the screen", "la evaluacion inicial", "empezar la evaluacion"],
    en: "The screening is the short set of questions on our /screen page: what kind of company you have, how many employees, and what records you keep. It takes about 2 minutes and gives you the published up-to estimate for a company your size. It is the first step — it does not commit you to anything, and the real valuation only happens after we review your data.",
    es: "La evaluación es el cuestionario corto de nuestra página /screen: qué tipo de empresa tienes, cuántos empleados y qué registros guardas. Toma unos 2 minutos y te da el estimado «hasta» publicado para una empresa de tu tamaño. Es el primer paso: no te compromete a nada, y la valoración real solo ocurre después de revisar tus datos.",
  },
  {
    topic: "watermark_preview",
    keys: ["watermark", "marca de agua", "vista previa", "preview", "quien puede ver mis datos", "who can see my data"],
    en: "Before anything is signed, nobody outside our review team sees your full data. Buyers only ever see watermarked previews of a dataset — enough to judge what it is, never the usable full copy. The full copy changes hands only after the purchase agreement is signed and the delivery is verified.",
    es: "Antes de que se firme algo, nadie fuera de nuestro equipo de revisión ve tus datos completos. Los compradores solo ven vistas previas con marca de agua de un conjunto de datos: lo suficiente para juzgar qué es, nunca la copia completa utilizable. La copia completa cambia de manos solo después de firmado el acuerdo de compra y verificada la entrega.",
  },
  {
    topic: "customer_safety",
    keys: ["datos de mis clientes", "customer data", "informacion de mis clientes", "my customers", "datos de clientes"],
    en: "Your customers' sensitive personal information is handled through the agreement and the review: before delivery, personal identifiers like Social Security, card and bank numbers are removed or flagged — by you where you can, and any that remain are removed on our side before any sale or license. If your data has sensitive categories in it, tell us during the review and we will walk through exactly how that part is handled before you deliver anything.",
    es: "La información personal sensible de tus clientes se maneja por medio del acuerdo y la revisión: antes de la entrega, los identificadores personales como Seguro Social y números de tarjeta y banco se quitan o se marcan — por ti donde puedas, y los que queden los eliminamos de nuestro lado antes de cualquier venta o licencia. Si tus datos tienen categorías sensibles, dínoslo durante la revisión y repasamos contigo exactamente cómo se maneja esa parte antes de que entregues nada.",
  },
  {
    topic: "years_back",
    keys: ["cuantos anos de registros", "how many years of records", "how far back", "registros viejos", "old records", "papeles de hace anos", "desde que ano"],
    en: "Older records are not a problem — in fact, depth helps. Data covering more years shows how a real business actually ran over time, and that history is part of what buyers want. There is no cutoff year we can give you in chat; the review looks at everything you have, from the oldest records to today.",
    es: "Los registros viejos no son un problema: de hecho, la profundidad ayuda. Datos que cubren más años muestran cómo operó una empresa real a lo largo del tiempo, y esa historia es parte de lo que buscan los compradores. No hay un año de corte que podamos darte en el chat; la revisión mira todo lo que tienes, desde los registros más viejos hasta hoy.",
  },
  {
    topic: "paper_records",
    keys: ["en papel", "paper files", "filing cabinet", "archivo fisico", "cajas de papeles", "boxes of papers", "escaneado", "scanning", "aceptan papel", "do you take paper"],
    en: "Paper counts too. Records in filing cabinets, boxes and folders are real data — they can be scanned and included in your delivery. If most of your history is on paper, say so in the screening or to our team and we will tell you how that part is handled in the review.",
    es: "El papel también cuenta. Los registros en archiveros, cajas y carpetas son datos reales: se pueden escanear e incluir en tu entrega. Si la mayor parte de tu historia está en papel, dilo en la evaluación o a nuestro equipo y te diremos cómo se maneja esa parte en la revisión.",
  },
  {
    topic: "ownership",
    keys: ["do i own my data", "soy el dueno", "puedo vender los datos de mi empresa", "can i sell my company data", "mis datos son mios"],
    en: "If the data belongs to your company, it is yours to sell a copy of — that is the whole idea: your records are an asset your business built. As part of the process you sign a manifest declaring the data is yours and accurate, which protects you and us. If someone else co-owns the records, tell us during the review so it is handled correctly before anything is signed.",
    es: "Si los datos pertenecen a tu empresa, son tuyos para vender una copia: esa es la idea completa, tus registros son un activo que tu negocio construyó. Como parte del proceso firmas un manifiesto declarando que los datos son tuyos y exactos, lo que te protege a ti y a nosotros. Si alguien más es copropietario de los registros, dínoslo durante la revisión para manejarlo correctamente antes de firmar nada.",
  },
  {
    topic: "small_business",
    keys: ["too small", "muy pequena", "empresa pequena", "small company", "small business", "pocos empleados", "few employees", "solo somos pocos"],
    en: "Small companies count. The published ladder starts at under 20 employees — up to $10K — because even a small company's years of invoices, photos and job records are real training material. What matters is what your records actually contain, and that only comes out in the review.",
    es: "Las empresas pequeñas cuentan. La tabla publicada empieza en menos de 20 empleados — hasta $10K — porque incluso los años de facturas, fotos y registros de trabajo de una empresa pequeña son material real de entrenamiento. Lo que importa es lo que tus registros contienen en realidad, y eso solo sale en la revisión.",
  },
  {
    topic: "fees",
    keys: ["does it cost me", "me cobran algo", "do you charge", "comision", "commission", "hay que pagar", "tengo que pagar"],
    en: "There is no charge to value your data, do the screening or talk with our team. The model is the other way around: we pay you — one payment, after your sample and full delivery pass verification. If anyone asks you for money in our name to 'release' a payment, that is not us.",
    es: "No hay ningún cargo por valorar tus datos, hacer la evaluación o hablar con nuestro equipo. El modelo es al revés: nosotros te pagamos a ti — un solo pago, después de que tu muestra y tu entrega completa pasen la verificación. Si alguien te pide dinero en nuestro nombre para «liberar» un pago, no somos nosotros.",
  },
  {
    topic: "obligation",
    keys: ["obligado", "obligated", "obligation", "sin compromiso", "no obligation", "change my mind", "cambie de opinion", "puedo cancelar", "can i cancel"],
    en: "Starting commits you to nothing. The screening is just information, and at every step — conversation, sample, agreement — you can stop and walk away. Nothing is final until you have read and signed the purchase agreement, and even the valuation is only an estimate until verification is done.",
    es: "Empezar no te compromete a nada. La evaluación es solo información, y en cada paso — conversación, muestra, acuerdo — puedes detenerte y retirarte. Nada es final hasta que hayas leído y firmado el acuerdo de compra, e incluso la valoración es solo un estimado hasta que se completa la verificación.",
  },
  {
    topic: "rejected",
    keys: ["si no compran", "what if you dont buy", "no califico", "doesnt qualify", "not approved", "rechazado", "rechazan"],
    en: "If the review finds the data does not match what was declared, there is no deal — and no penalty for you. We will tell you plainly what did not match. That is exactly why payment comes after verification, and why the numbers before it are labeled estimates.",
    es: "Si la revisión encuentra que los datos no coinciden con lo declarado, no hay trato — y no hay penalización para ti. Te diremos claramente qué no coincidió. Por eso mismo el pago llega después de la verificación, y los números anteriores están marcados como estimados.",
  },
  {
    topic: "human",
    keys: ["hablar con alguien", "una persona", "humano", "telefono", "llamar", "talk to someone", "a person", "human", "phone", "call you", "whatsapp", "correo", "email"],
    en: "You can reach a person two ways, right from this chat: tap «Continue on WhatsApp» to message us, or «Send by email» and we will reply to your email. Both buttons are always at the bottom of this chat.",
    es: "Puedes llegar a una persona de dos formas, desde este mismo chat: toca «Seguir por WhatsApp» para escribirnos, o «Enviar por email» y te respondemos a tu correo. Ambos botones están siempre al final de este chat.",
  },
  {
    topic: "greeting",
    keys: ["hola", "buenas", "buenos dias", "buenas tardes", "hello", "hi", "hey", "good morning", "good afternoon"],
    en: "Hello! I can explain how DATA Patrimonio works: how we buy your data (Direct purchase with exclusivity), how the valuation and the quality gate work, and how your data is stored. What would you like to know?",
    es: "¡Hola! Puedo explicarte cómo funciona DATA Patrimonio: cómo compramos tus datos (Compra directa con exclusividad), cómo funciona la valoración y la puerta de calidad, y cómo se guardan tus datos. ¿Qué te gustaría saber?",
  },
];

const FALLBACK = {
  en: "I don't have an answer for that in what I can explain here, and I don't want to invent one. A person on our team can answer you: tap «Continue on WhatsApp» or «Send by email» below and we'll take it from there.",
  es: "No tengo una respuesta para eso dentro de lo que puedo explicar aquí, y no quiero inventar una. Una persona de nuestro equipo sí puede responderte: toca «Seguir por WhatsApp» o «Enviar por email» aquí abajo y lo seguimos por ahí.",
};

// answerChat(message, lang) → { topic, inScope, handoff, text }
function answerChat(message, lang) {
  const l = lang === "es" ? "es" : "en";
  const m = " " + norm(message) + " ";
  for (const item of KB) {
    if (item.keys.some(k => m.includes(norm(k)))) {
      return { topic: item.topic, inScope: true, handoff: false, text: item[l] };
    }
  }
  return { topic: "out_of_scope", inScope: false, handoff: true, text: FALLBACK[l] };
}

module.exports = { answerChat, KB };
