/* DATA Patrimonio — every word on the site, in English and Spanish.
   O = answer options (codes are the engine's and the database's own keys)
   T = page text, AG = the draft agreement. Edit wording here only. */
const O={
 sector:[["gc","General construction","Construcción general","t"],["stucco","Stucco","Stucco","t"],["paint","Painting","Pintura","t"],["roof","Roofing","Roofing","t"],["elec","Electrical","Electricidad","t"],["plumb","Plumbing","Plomería","t"],["hvac","HVAC","HVAC","t"],["remodel","Remodeling","Remodelación","t"],["realestate","Real-estate development","Desarrollo inmobiliario","o"],["mfg","Manufacturing","Manufactura","o"],["transport","Transport & logistics","Transporte y logística","o"],["health","Health","Salud","o"],["legal","Legal","Legal","o"],["accounting","Accounting","Contabilidad","o"],["restaurant","Restaurants","Restaurantes","o"],["retail","Retail","Comercio y tiendas","o"],["services","Professional services","Servicios profesionales","o"],["tech","Technology","Tecnología","o"],["agri","Agriculture","Agricultura","o"],["other","Other","Otro","o"]],
 years:[["under3","Less than 3","Menos de 3"],["3to5","3–5","3–5"],["5to10","5–10","5–10"],["over10","More than 10","Más de 10"]],
 emp:[["1to10","1–10","1–10"],["11to25","11–25","11–25"],["26to50","26–50","26–50"],["51to75","51–75","51–75"],["over75","More than 75","Más de 75"]],
 types:[["invoices","Invoices","Facturas"],["quotes","Quotes","Cotizaciones"],["contracts","Contracts","Contratos"],["drawings","Drawings / plans","Planos"],["email","Emails","Correos"],["photos","Photos","Fotos"],["accounting","Accounting","Contabilidad"]],
 vol:[["under1k","Under 1,000","Menos de 1,000"],["1kto10k","1,000 – 10,000","1,000 a 10,000"],["10kto50k","10,000 – 50,000","10,000 a 50,000"],["over50k","More than 50,000","Más de 50,000"]],
 rev:[["under2m","Under $2M","Menos de $2M"],["2to5m","$2M – $5M","$2M – $5M"],["5to10m","$5M – $10M","$5M – $10M"],["10to20m","$10M – $20M","$10M – $20M"],["over20m","Over $20M","Más de $20M"]],
 fmt:[["digital_structured","Structured digital","Digital estructurado"],["mixed","Mixed","Mixto"],["paper_scans","Paper or scanned","Papel o escaneado"]],
 freq:[["ongoing","Yes, it keeps growing","Sí, sigue creciendo"],["static","No, it's historical","No, es histórico"]],
 track:[["compra_directa","Direct purchase with exclusivity","Compra directa con exclusividad"]],
 tier:[["Bronce","Bronze","Bronce"],["Plata","Silver","Plata"],["Oro","Gold","Oro"],["Platino","Platinum","Platino"]],
 status:[["Nuevo","New","Nuevo"],["Contactado","Contacted","Contactado"],["Papel enviado","Paper sent","Papel enviado"],["Firmado","Signed","Firmado"],["Muestra recibida","Sample received","Muestra recibida"],["Verificado","Verified","Verificado"],["Pagado","Paid","Pagado"],["En el vault","In the vault","En el vault"]],
 bkstatus:[["pending","Pending","Pendiente"],["confirmed","Confirmed","Confirmada"],["done","Done","Completada"]],
 bkzoom:[["none","Not created","Sin crear"],["queued","Queued","En cola"],["created","Created","Creado"],["failed","Failed","Falló"]],
 /* qualifier questionnaire (Nov 26 2026) — codes match server/options.js */
 industry:[["construction_trades","Construction & Trades","Construcción y oficios"],["accounting","Accounting","Contabilidad"],["legal","Legal","Legal"],["realestate","Real Estate","Bienes raíces"],["tech_software","Technology & Software","Tecnología y software"],["finance_banking","Finance & Banking","Finanzas y banca"],["insurance","Insurance","Seguros"],["professional_services","Professional Services","Servicios profesionales"],["marketing_media","Marketing / Advertising / Media","Marketing / Publicidad / Medios"],["healthcare","Healthcare","Salud"],["manufacturing","Manufacturing","Manufactura"],["other","Other","Otro"]],
 authority:[["can_approve","I can approve","Yo puedo aprobar"],["partner_signoff","Need partner sign-off","Necesito la aprobación de un socio"]],
 empband:[["under20","Under 20","Menos de 20"],["20to50","20–50","20–50"],["51to150","51–150","51–150"],["151to500","151–500","151–500"],["over500","500+","500+"]],
 yearsband:[["y0to3","0–3 years","0–3 años"],["y4to6","4–6 years","4–6 años"],["y7to10","7–10 years","7–10 años"],["y11to14","11–14 years","11–14 años"],["y15plus","15+ years","15+ años"]],
 position:[["founder","Founder","Fundador"],["owner","Owner","Dueño"],["president","President","Presidente"],["ceo","CEO","CEO"],["board","Board Member","Miembro de la junta"],["csuite","C-Suite","Directivo (C-Suite)"],["other","Other","Otro"]],
 leadstatus:[["new","New","Nuevo"],["called","Called","Llamado"],["booked","Booked","Reservado"],["not_interested","Not interested","No interesado"]],
 leadsource:[["site_gate","Website","Sitio web"],["meta_instant_form","Meta ad form","Formulario de anuncio Meta"],["manual","Manual","Manual"]]
};
const T={
en:{tag:"Your data is your legacy",heroT:"Your data is your legacy.",heroP:"AI companies need the real-world experience of companies like yours. Your invoices, quotes, contracts and emails from years of work are worth money. Find out how much in 2 minutes.",cta:"Value my data →",trust:"No commitment. Your information stays private and secure.",soundOff:"Listen to music",soundOn:"Music on",heroChip:"Years of work, turned into value",
 steps:["Your company","Your data","Size & format","Your valuation","Book your appointment","Agreement & signature","Done"],stepOf:(i,n)=>`Step ${i} of ${n}`,
 subs:["Tell us about your business.","What records do you keep, and for how many years?","Last questions before your valuation.","This is what your data could be worth.","Pick a weekday for your Zoom call — one daily slot at 2:00 PM ET, and we go over your valuation together.","Two pages. No hidden fine print.","You're in."],
 back:"Back",next:"Continue",see:"See my valuation",toContract:"Continue to agreement",submit:"Sign and submit",
 qSector:"Sector",gT:"Construction & trades",gO:"Every other industry",qBiz:"Years in business",qEmp:"Employees",qRec:"Years of records",qTypes:"Record types (choose all you have)",qVol:"Approximate number of records",
 qRev:"Annual revenue",qFmt:"Data format",qFreq:"Does the data keep growing?",qTrack:"How we buy your data",
 trackD:{compra_directa:"We buy your data and acquire the rights exclusively; you keep your own copy. One-time payment once your sample and delivery pass verification. We can resell and license the data."},
 rangeL:"Estimated value of your data",upToL:"Your company data could be worth up to",tierL:"Your data tier",scoreL:"Data score",built:"How we calculated your number",
 fl:{base:"Base from annual revenue",fYears:"Years of records",fEmployees:"Employees",fTypes:"Record types",fFormat:"Format",fFrequency:"Keeps growing"},pointL:"Point estimate",
 typesN:n=>`${n} type${n===1?"":"s"}`,
 disc:"Preliminary estimate. The final price is confirmed once we verify your documentation and a sample of your data.",
 buyNote:"Direct purchase with exclusivity: payment is made only after your sample and delivery pass verification.",
 intro:"This is the complete agreement: two pages, with every condition in plain view. By signing you accept the exclusive direct purchase (transfer of rights), you confirm the data is yours and correct, and you understand your data may be resold and used to train artificial-intelligence systems. Signing here records your intent and your manifest — it does not by itself complete the sale. The agreement is executed in DocuSign, and payment follows approval of your full delivery, not just the sample. (Draft text, subject to final legal review.)",
 fCo:"Company name",fOwner:"Owner name",fEmail:"Email",fPhone:"Phone",agT:"Agreement",manT:"Data manifest: confirm each item",
 man:["I own this data or have the legal right to sell it.","The data is accurate and matches what I described in this form.","I will remove or flag customers' personal details (Social Security, card and bank numbers, health information) before delivery.","I keep my own copy of the data.","My sample and full delivery will match this manifest. If they don't, there is no deal."],
 sigL:"Signature — click to choose your signature",dateL:"Date",
 sigClick:"Click here to sign",sigHint:"Pick a typed signature style or draw your own with your finger or mouse.",sigChosen:"Signature chosen — click to change it",sigModalT:"Choose how your signature should look",sigTabType:"Type",sigTabDraw:"Draw",sigPrompt:"Type your full name and pick a style:",sigPh:"Your full name",sigDrawPrompt:"Draw your signature in the box with your finger or mouse:",sigClear:"Clear",sigCancel:"Cancel",sigUse:"Use this signature",sigDrawEmpty:"Draw your signature in the box first.",sigStyles:"Signature styles",
 errSigMatch:"The typed signature must match the representative's name.",errSigMissing:"Click the signature box and pick or draw your signature to continue.",errEmailTld:"That email ending is not a real domain — for example, .jet is not valid. Did you mean .com? Check the ending (.com, .net, .org…).",errEmailFmt:"That email is not in a valid format. It should look like name@company.com, with no spaces.",
 e1:"Choose all three to continue.",e2:"Choose the years, at least one type, and the volume.",e3:"Choose all three to continue.",e5:"Fill in company, owner and an email or phone, check every manifest item, and sign in the signature window.",eSave:"We couldn't save right now. Please try again.",
 doneH:(n,f)=>`Done, ${n}! Your folio is ${f}.`,
 doneP:"Next step: we contact you to ask for a small sample of your data. If the sample confirms what you declared, you send the full delivery — payment follows approval of the full delivery, not just the sample — and we pay you from our company in the United States.",
 upT:"Upload your sample here (optional for now)",drop:"Drag files here or tap to choose",dropS:"Excel, CSV, PDF, photos. Up to 10 files, 20 MB each.",upOk:"Attached to your folio",upLocal:"Recorded by name only (uploads are off in this view).",upFail:"Upload failed",again:"Start a new valuation",
 fbT:"Something you don't like? Tell us",fbPh:"Your comment…",fbSend:"Send comment",fbOk:"Thanks. Your comment was saved and our team will review it.",
 howT:"How it works inside",
 how:["You value your data in 2 minutes.","You sign a short, clear agreement.","You upload a sample through a secure link.","We verify the sample matches what you declared.","We pay you.","Your data is kept in a secure offline vault and offered to AI companies under the terms you signed."],
 mkT:"What the market really pays",mkS:"Research from November 2026. We show what is documented, what is inferred, and what can't be verified.",
 dealsT:"Documented deals",dealsTag:"Provider-reported and anonymized; all perpetual-exclusive. HVAC figure press-reported.",
 deals:[["Roofing",450000],["General contractor",300000],["Solar",275000],["HVAC (approx.)",150000],["Marketing agency",110000]],
 bandsT:"Price bands",bandsTag:"Our inference from the documented deals, not published prices.",bands:[["Small firms",25000,110000],["Medium firms",110000,300000],["Large SMB",275000,450000]],
 advT:"Advertised vs documented",adv:["Several AI-data programs (micro1, Mercor, Handshake, Mode, Scale and others) advertise $100K–$5M. We found no seller-confirmed payment to a small business at those levels.","Data marketplaces keep 15–30% of each sale. One well-known program publicizes a 50/50 split, but that is a referral-partner split; the data owner's share is not published.","Your purchase price is agreed in writing before intake, and paid once your delivery is verified and approved.","We found no competitor marketing in Spanish to Hispanic business owners."],
 cantT:"What can't be verified",cantP:"No seller-confirmed payment exists in public sources for any of the big programs. Treat advertised figures as marketing until a seller confirms them.",
 foot:"DATA Patrimonio is a trade name of Data Is Money LLC. Valuations on this page are preliminary estimates subject to sample and documentation verification; no payment is made before the quality gate described in the agreement is complete.",
 adT:"Team panel",adSub:"Submissions, statuses and feedback, live.",tabSubs:"Submissions",tabFb:"Feedback",tabHow:"How it works inside",tabEng:"Engine & validation",
 cols:["Folio","Date","Company","Sector","Track","Estimate","Tier","Score","Status","Contact","Sample"],fcols:["Date","Step","Folio","Comment"],
 k1:"Submissions",k2:"Pipeline (high end)",k3:"Waiting on contact",k4:"Feedback",k5:"Appointments",empty:"Nothing yet. Submissions appear here the moment a seller signs.",fEmpty:"No feedback yet.",
 exCsv:"Download CSV",exJson:"Download JSON",exCopy:"Copy JSON",copied:"Copied",
 noAccess:"The team panel is for editors of this page only.",localOnly:"Shared storage isn't available in this view, so this shows only submissions made in this browser.",
 pipeT:"The pipeline, step by step",
 pipe:[["Automatic valuation","Answers go into the engine: a base from the revenue band, times years of records, employees, record types, format and whether the data keeps growing. Out come the range, the tier (Bronze to Platinum) and a 0–100 score."],["Signed manifest","Before any firm number, the seller declares in writing that the data is theirs and accurate. That manifest is the legal base for everything else."],["Sample and verification","The seller uploads a sample. The team compares it with the manifest: record count, format, fields, accuracy. If it doesn't match, there's no deal. That is the quality gate."],["Agreement and DocuSign","Two pages, plain language, every disclosure. Signed here; the formal envelope goes out by DocuSign for the executed copy."],["Delivery and vault","The full data comes in through a secure upload link and goes to an offline vault with logged access. The company carries the risk, backed by insurance."],["Payment","We buy a copy outright, with exclusivity — there is no license track. Payment is released when your delivery is verified and approved."]],
 engT:"Engine settings (02-valuation-engine.js)",valT:"Validation profiles from the build kit",vcols:["Profile","Inputs","Point","Range","Tier","Score","Kit expects","Result"],pass:"Pass",miss:"Misses",
 valNote:"Constants were not changed to force a pass, as the kit instructs. Profile A has no record types named, so it is run with the 3 lowest-weight types and with 3 including email and accounting. Profile D asks for $20–50M revenue; the engine has one band for everything over $20M.",backFunnel:"Back to the seller funnel",stepWord:"Step",resultWord:"Done screen"},
es:{tag:"Tus datos son patrimonio",heroT:"Tus datos son patrimonio.",heroP:"Las empresas de AI necesitan la experiencia real de empresas como la tuya. Tus facturas, cotizaciones, contratos y correos de años de trabajo valen dinero. Descubre cuánto en 2 minutos.",cta:"Valorar mis datos →",trust:"Sin compromiso. Tu información se mantiene privada y segura.",soundOff:"Escuchar música",soundOn:"Música activada",heroChip:"Años de trabajo, convertidos en valor",
 steps:["Tu empresa","Tus datos","Tamaño y formato","Tu valoración","Reserva tu cita","Contrato y firma","Listo"],stepOf:(i,n)=>`Paso ${i} de ${n}`,
 subs:["Cuéntanos de tu negocio.","¿Qué registros guardas y de cuántos años?","Últimas preguntas antes de tu valoración.","Esto es lo que podrían valer tus datos.","Elige un día entre semana para tu llamada por Zoom — un solo horario diario a las 2:00 PM ET, y hablamos de tu valoración juntos.","Dos páginas. Sin letra pequeña escondida.","Ya estás dentro."],
 back:"Atrás",next:"Continuar",see:"Ver mi valoración",toContract:"Continuar al contrato",submit:"Firmar y enviar",
 qSector:"Sector",gT:"Construcción y oficios",gO:"Todas las demás industrias",qBiz:"Años en el negocio",qEmp:"Empleados",qRec:"Años de registros",qTypes:"Tipos de registro (elige todos los que tengas)",qVol:"Volumen aproximado de registros",
 qRev:"Ingresos anuales",qFmt:"Formato de los datos",qFreq:"¿Los datos siguen creciendo?",qTrack:"Cómo compramos tus datos",
 trackD:{compra_directa:"Compramos tus datos y adquirimos los derechos en exclusiva; tú conservas tu copia. Pago único cuando tu muestra y la entrega pasan la verificación. Nosotros podemos revenderlos y licenciarlos."},
 rangeL:"Valor estimado de tus datos",upToL:"Los datos de tu empresa podrían valer hasta",tierL:"Nivel de tus datos",scoreL:"Puntuación de datos",built:"Así calculamos tu número",
 fl:{base:"Base por ingresos anuales",fYears:"Años de registros",fEmployees:"Empleados",fTypes:"Tipos de registro",fFormat:"Formato",fFrequency:"Siguen creciendo"},pointL:"Estimado puntual",
 typesN:n=>`${n} tipo${n===1?"":"s"}`,
 disc:"Estimado preliminar. El precio final se confirma cuando verifiquemos tu documentación y una muestra de tus datos.",
 buyNote:"Compra directa con exclusividad: el pago se hace solo cuando tu muestra y la entrega pasan la verificación.",
 intro:"Este es el acuerdo completo: dos páginas, con todas las condiciones a la vista. Al firmar aceptas la compra directa con exclusividad (transferencia de derechos), confirmas que los datos son tuyos y que son correctos, y entiendes que tus datos podrán ser revendidos y usados para entrenar sistemas de inteligencia artificial. Firmar aquí registra tu intención y tu manifiesto — por sí solo no completa la venta. El acuerdo se ejecuta en DocuSign, y el pago se hace cuando se apruebe tu entrega completa, no solo la muestra. (Texto borrador — sujeto a revisión legal final.)",
 fCo:"Nombre de la empresa",fOwner:"Nombre del dueño",fEmail:"Correo electrónico",fPhone:"Teléfono",agT:"Acuerdo",manT:"Manifiesto de datos: confirma cada punto",
 man:["Soy dueño de estos datos o tengo el derecho legal de venderlos.","Los datos son exactos y coinciden con lo que describí en este formulario.","Quitaré o marcaré los datos personales de mis clientes (Seguro Social, números de tarjeta y de banco, información de salud) antes de entregar.","Me quedo con mi propia copia de los datos.","Mi muestra y la entrega completa coincidirán con este manifiesto. Si no coinciden, no hay trato."],
 sigL:"Firma — haz clic para elegir tu firma",dateL:"Fecha",
 sigClick:"Haz clic aquí para firmar",sigHint:"Elige un estilo de firma escrita o dibuja la tuya con el dedo o el mouse.",sigChosen:"Firma elegida — haz clic para cambiarla",sigModalT:"Elige cómo quieres que se vea tu firma",sigTabType:"Escribir",sigTabDraw:"Dibujar",sigPrompt:"Escribe tu nombre completo y elige un estilo:",sigPh:"Tu nombre completo",sigDrawPrompt:"Dibuja tu firma en el recuadro con el dedo o el mouse:",sigClear:"Borrar",sigCancel:"Cancelar",sigUse:"Usar esta firma",sigDrawEmpty:"Primero dibuja tu firma en el recuadro.",sigStyles:"Estilos de firma",
 errSigMatch:"La firma escrita debe coincidir con el nombre del representante.",errSigMissing:"Haz clic en el recuadro de firma y elige o dibuja tu firma para continuar.",errEmailTld:"La terminación de ese correo no es un dominio real — por ejemplo, .jet no es válido. ¿Quisiste decir .com? Revisa la terminación (.com, .net, .org…).",errEmailFmt:"Ese correo no tiene un formato válido. Debe ser como nombre@empresa.com, sin espacios.",
 e1:"Elige las tres opciones para continuar.",e2:"Elige los años, al menos un tipo y el volumen.",e3:"Elige las tres opciones para continuar.",e5:"Completa empresa, dueño y un correo o teléfono, marca cada punto del manifiesto y firma en la ventana de firma.",eSave:"No pudimos guardar ahora. Intenta de nuevo.",
 doneH:(n,f)=>`¡Listo, ${n}! Tu folio es ${f}.`,
 doneP:"El siguiente paso: te contactamos para pedirte una muestra pequeña de tus datos. Si la muestra confirma lo que declaraste, envías la entrega completa — el pago se hace cuando se apruebe la entrega completa, no solo la muestra — y te pagamos desde nuestra empresa en Estados Unidos.",
 upT:"Sube tu muestra aquí (opcional por ahora)",drop:"Arrastra archivos aquí o toca para escoger",dropS:"Excel, CSV, PDF, fotos. Hasta 10 archivos de 20 MB.",upOk:"Adjunto a tu folio",upLocal:"Registrado solo por nombre (la carga está apagada en esta vista).",upFail:"Falló la carga",again:"Empezar una nueva valoración",
 fbT:"¿Algo no te gusta? Cuéntanos",fbPh:"Tu comentario…",fbSend:"Enviar comentario",fbOk:"Gracias. Tu comentario quedó guardado y lo revisa nuestro equipo.",
 howT:"Cómo funciona por dentro",
 how:["Valoras tus datos en 2 minutos.","Firmas un acuerdo corto y claro.","Subes una muestra por un enlace seguro.","Verificamos que la muestra coincide con lo declarado.","Te pagamos.","Tus datos se guardan en una bóveda segura fuera de línea y se ofrecen a empresas de AI bajo las condiciones que firmaste."],
 mkT:"Lo que el mercado realmente paga",mkS:"Investigación de noviembre de 2026. Mostramos lo documentado, lo inferido y lo que no se puede verificar.",
 dealsT:"Tratos documentados",dealsTag:"Reportados por el proveedor y anonimizados; todos perpetuos y exclusivos. La cifra de HVAC viene de prensa.",
 deals:[["Roofing",450000],["Contratista general",300000],["Solar",275000],["HVAC (aprox.)",150000],["Agencia de marketing",110000]],
 bandsT:"Bandas de precio",bandsTag:"Nuestra inferencia a partir de los tratos documentados, no precios publicados.",bands:[["Empresas pequeñas",25000,110000],["Empresas medianas",110000,300000],["PyME grande",275000,450000]],
 advT:"Lo anunciado vs. lo documentado",adv:["Varios programas de datos para AI (micro1, Mercor, Handshake, Mode, Scale y otros) anuncian de $100K a $5M. No encontramos ningún pago confirmado por un vendedor pequeño a esos niveles.","Los mercados de datos se quedan con 15–30% de cada venta. Un programa conocido publicita un reparto 50/50, pero es el reparto de un socio referidor; la parte del dueño de los datos no se publica.","Tu precio de compra se acuerda por escrito antes de recibir los datos, y se paga cuando tu entrega está verificada y aprobada.","No encontramos ningún competidor que se anuncie en español a dueños de negocios hispanos."],
 cantT:"Lo que no se puede verificar",cantP:"En fuentes públicas no existe ningún pago confirmado por un vendedor en ninguno de los programas grandes. Las cifras anunciadas son publicidad hasta que un vendedor las confirme.",
 foot:"DATA Patrimonio es la marca comercial de Data Is Money LLC. Las valoraciones de esta página son estimaciones preliminares sujetas a verificación de muestra y documentación; ningún pago se realiza antes de completar la puerta de calidad descrita en el acuerdo.",
 adT:"Panel del equipo",adSub:"Solicitudes, estados y comentarios, en vivo.",tabSubs:"Solicitudes",tabFb:"Comentarios",tabHow:"Cómo funciona por dentro",tabEng:"Motor y validación",
 cols:["Folio","Fecha","Empresa","Sector","Modalidad","Estimado","Nivel","Puntaje","Estado","Contacto","Muestra"],fcols:["Fecha","Paso","Folio","Comentario"],
 k1:"Solicitudes",k2:"En proceso (tope)",k3:"Esperando contacto",k4:"Comentarios",k5:"Citas",empty:"Nada todavía. Las solicitudes aparecen aquí en cuanto un vendedor firma.",fEmpty:"Sin comentarios todavía.",
 exCsv:"Descargar CSV",exJson:"Descargar JSON",exCopy:"Copiar JSON",copied:"Copiado",
 noAccess:"El panel del equipo es solo para editores de esta página.",localOnly:"El almacenamiento compartido no está disponible en esta vista; solo se ven las solicitudes hechas en este navegador.",
 pipeT:"El proceso, paso a paso",
 pipe:[["Valoración automática","Las respuestas entran al motor: una base por banda de ingresos, por años de registros, empleados, tipos de registro, formato y si los datos siguen creciendo. Salen el rango, el nivel (Bronce a Platino) y una puntuación de 0 a 100."],["Manifiesto firmado","Antes de cualquier número firme, el vendedor declara por escrito que los datos son suyos y exactos. Ese manifiesto es la base legal de todo lo demás."],["Muestra y verificación","El vendedor sube una muestra. El equipo la compara con el manifiesto: conteo de registros, formato, campos, exactitud. Si no coincide, no hay trato: esa es la puerta de calidad."],["Acuerdo y DocuSign","Dos páginas, lenguaje claro, todas las divulgaciones. Se firma aquí; el sobre formal sale por DocuSign para la copia ejecutada."],["Entrega y bóveda","Los datos completos entran por un enlace seguro y van a una bóveda fuera de línea con acceso registrado. La compañía carga con el riesgo, respaldada por seguro."],["Pago","Compramos una copia de forma directa, con exclusividad — no existe la modalidad de licencia. El pago se libera cuando tu entrega está verificada y aprobada."]],
 engT:"Configuración del motor (02-valuation-engine.js)",valT:"Perfiles de validación del kit",vcols:["Perfil","Datos","Puntual","Rango","Nivel","Puntaje","El kit espera","Resultado"],pass:"Pasa",miss:"No pasa",
 valNote:"No se cambiaron las constantes para forzar que pase, como pide el kit. El perfil A no dice qué tipos de registro; se corre con los 3 de menor peso y con 3 que incluyen correos y contabilidad. El perfil D pide ingresos de $20–50M; el motor tiene una sola banda para todo lo que pasa de $20M.",backFunnel:"Volver al formulario",stepWord:"Paso",resultWord:"Pantalla final"}
};

const AG={
en:[["","Parties and purpose","Data Is Money LLC, doing business as DATA Patrimonio (\"the Company\"), buys historical business data from the seller identified in this form (\"the Seller\") in an exclusive direct purchase, for resale and licensing, including to companies that train artificial-intelligence models."],
 ["","Seller keeps a copy","The Company receives a copy. The Seller always keeps its own copy and may keep using it in its business."],
 ["compra_directa","Direct purchase with exclusivity","The Seller transfers all rights to the delivered copy, exclusively, including the right to resell it, license it and use it to train AI models. Payment is one-time, released only after the full delivery — not just the sample — is verified against the manifest and approved. Once payment is made, the sale is final. The Seller releases the Company from later claims over the sold copy."],
 ["","Quality gate and clawback","Every price is preliminary until a sample and the full delivery are verified against the signed manifest. If the data does not match, the Company may decline the deal. If a defect is found after payment, the Seller returns the affected amount."],
 ["","Privacy","The Seller removes or flags customers' personal identifiers before delivery. The Company removes any that remain before any sale."],
 ["","Storage and insurance","Delivered data is stored in an offline vault with logged access. The Company carries the risk of loss while it holds the data and maintains insurance for it."],
 ["","Signature","Signing here records the Seller's intent and the manifest. The executed agreement is delivered by DocuSign. This text is a draft until counsel approves the final paper."]],
es:[["","Partes y objeto","Data Is Money LLC, operando como DATA Patrimonio (\"la Compañía\"), compra datos comerciales históricos del vendedor identificado en este formulario (\"el Vendedor\") en una compra directa con exclusividad, para revenderlos y licenciarlos, incluso a compañías que entrenan modelos de inteligencia artificial."],
 ["","El Vendedor conserva una copia","La Compañía recibe una copia. El Vendedor siempre conserva su propia copia y puede seguir usándola en su negocio."],
 ["compra_directa","Compra directa con exclusividad","El Vendedor transfiere todos los derechos sobre la copia entregada, en exclusiva, incluidos el derecho de revenderla, licenciarla y usarla para entrenar modelos de AI. El pago es único y se libera solo cuando la entrega completa — no solo la muestra — esté verificada contra el manifiesto y aprobada. Una vez hecho el pago, la venta es final. El Vendedor libera a la Compañía de reclamaciones posteriores sobre la copia vendida."],
 ["","Puerta de calidad y devolución","Todo precio es preliminar hasta verificar una muestra y la entrega completa contra el manifiesto firmado. Si los datos no coinciden, la Compañía puede rechazar el trato. Si se encuentra un defecto después del pago, el Vendedor devuelve el monto afectado."],
 ["","Privacidad","El Vendedor quita o marca los identificadores personales de sus clientes antes de entregar. La Compañía elimina los que queden antes de cualquier venta."],
 ["","Almacenamiento y seguro","Los datos entregados se guardan en una bóveda fuera de línea con acceso registrado. La Compañía carga con el riesgo de pérdida mientras tiene los datos y mantiene un seguro para ello."],
 ["","Firma","Firmar aquí registra la intención del Vendedor y el manifiesto. El acuerdo ejecutado se entrega por DocuSign. Este texto es un borrador hasta que un abogado apruebe el documento final."]]
};


/* team-panel sign-in and server messages */
Object.assign(T.en,{loginT:"Team sign-in",loginS:"Sign in with your own @dataismoney.ai email and password to see submissions and feedback.",em:"Email",pw:"Password",signIn:"Sign in",badPw:"Wrong email or password, or too many tries. Wait a minute and try again.",logout:"Sign out",netErr:"Can't reach the server. Check your connection and try again.",upToken:"This upload link has expired. Contact us and we'll send a new one."});
Object.assign(T.es,{loginT:"Acceso del equipo",loginS:"Entra con tu correo @dataismoney.ai y tu contraseña para ver solicitudes y comentarios.",em:"Correo electrónico",pw:"Contraseña",signIn:"Entrar",badPw:"Correo o contraseña incorrectos, o demasiados intentos. Espera un minuto y vuelve a intentar.",logout:"Salir",netErr:"No podemos conectar con el servidor. Revisa tu conexión e intenta de nuevo.",upToken:"Este enlace de carga venció. Contáctanos y te enviamos uno nuevo."});

/* soft launch (Nov 24 2026): top navigation windows, prominent comment
   button, Security/Vault + FAQ + Contact windows, live chat widget */
Object.assign(T.en,{
 nav:{inicio:"Home",como:"How it works",valua:"Value my data",seguridad:"Security & Vault",preguntas:"FAQ",contacto:"Contact",login:"Login"},
 fbNav:"Leave us a comment",fbModalT:"Tell us what you think",fbModalS:"What don't you like? What should we change? Anything you want to tell us goes straight to our team.",
 secT:"Security & the Vault",secS:"How your data is protected, from upload to storage.",
 sec:[["Offline vault","Delivered data is stored in an offline vault with logged access. The master copy is never shown to buyers."],["Separate viewing copies","Buyers review a separate, controlled copy — never the master — under the terms you signed."],["Quality gate first","Nothing is stored for sale until your sample and delivery are verified against the signed manifest."],["Insurance","The Company carries the risk of loss while it holds the data and maintains insurance for it."],["Privacy removed first","You remove or flag customers' personal identifiers before delivery; we remove any that remain before any sale or license."]],
 faqT:"Frequently asked questions",
 faq:[["How does it work?","You value your data in 2 minutes, sign a short agreement, upload a sample through a secure link, we verify it matches what you declared, and we pay you."],
 ["Do you buy my data, or license it?","We buy it. We purchase a copy of your data outright, with exclusivity — you keep your own copy and may keep using it in your business. The copy we buy is ours: we can resell it and license it, including to companies that train AI models. There is no license track and no revenue share."],
 ["When do I get paid?","When your delivery is verified and approved. There is no upfront payment: your sample and your full delivery must pass the quality gate first, and payment follows approval."],
 ["Is the valuation final?","No. Every valuation here is a preliminary estimate. The final price is confirmed once we verify your documentation and a sample of your data."],
 ["What if my sample doesn't match what I declared?","Then there is no deal. That verification is the quality gate, and it protects both sides."],
 ["Do I keep my data?","Yes. You always keep your own copy and may keep using it in your business. We only receive a copy."],
 ["Have you closed deals yet?","Not yet — we are launching now. That is why every number on this page is labeled a preliminary estimate, and why payment only happens after the quality gate is complete."]],
 conT:"Contact",conS:"Talk to a person on our team.",conWa:"Message us on WhatsApp",conWaMsg:"Hello, I have a question about DATA Patrimonio.",
 conFormT:"Send us an email message",fName:"Your name (optional)",fMsg:"Your message",conSend:"Send message",conOk:"Thanks — your message was saved and our team will reply to your email.",chatNote:"Faster: the chat button at the bottom right answers the most common questions right away.",
 chatT:"Chat with us",chatOpen:"Chat with us",chatHello:"Hello! I can explain how DATA Patrimonio works — how we buy your data, the valuation, the quality gate and the vault. What would you like to know?",chatPh:"Write your question…",chatSend:"Send",chatWa:"Continue on WhatsApp",chatEmail:"Send by email",chatEmailT:"Send your question by email and we'll reply to you.",chatSent:"Sent. Our team will reply to your email.",
 tabChats:"Chats",tabContact:"Messages",chatCols:["Session","Date","Language","Conversation"],contactCols:["Date","Name","Email","Track","Message"],chatEmpty:"No chats yet.",contactEmpty:"No email messages yet.",generalWord:"General"
});
Object.assign(T.es,{
 nav:{inicio:"Inicio",como:"Cómo funciona",valua:"Valúa tus datos",seguridad:"Seguridad y bóveda",preguntas:"Preguntas",contacto:"Contacto",login:"Iniciar sesión"},
 fbNav:"Déjanos tu comentario",fbModalT:"Cuéntanos qué piensas",fbModalS:"¿Qué no te gusta? ¿Qué deberíamos cambiar? Todo lo que nos digas llega directo a nuestro equipo.",
 secT:"Seguridad y la bóveda",secS:"Cómo se protegen tus datos, desde la carga hasta el almacenamiento.",
 sec:[["Bóveda fuera de línea","Los datos entregados se guardan en una bóveda fuera de línea con acceso registrado. La copia maestra nunca se muestra a los compradores."],["Copias de revisión separadas","Los compradores revisan una copia separada y controlada — nunca la maestra — bajo las condiciones que firmaste."],["Primero la puerta de calidad","Nada se almacena para la venta hasta verificar tu muestra y tu entrega contra el manifiesto firmado."],["Seguro","La Compañía carga con el riesgo de pérdida mientras tiene los datos y mantiene un seguro para ello."],["Privacidad eliminada primero","Tú quitas o marcas los identificadores personales de tus clientes antes de entregar; nosotros eliminamos los que queden antes de cualquier venta o licencia."]],
 faqT:"Preguntas frecuentes",
 faq:[["¿Cómo funciona?","Valoras tus datos en 2 minutos, firmas un acuerdo corto, subes una muestra por un enlace seguro, verificamos que coincide con lo declarado y te pagamos."],
 ["¿Compran mis datos o los licencian?","Los compramos. Compramos una copia de tus datos de forma directa, con exclusividad — tú conservas tu propia copia y puedes seguir usándola en tu negocio. La copia que compramos es nuestra: podemos revenderla y licenciarla, incluso a compañías que entrenan modelos de AI. No existe la modalidad de licencia ni el reparto de ingresos."],
 ["¿Cuándo me pagan?","Cuando tu entrega esté verificada y aprobada. No hay pago por adelantado: tu muestra y tu entrega completa deben pasar primero la puerta de calidad, y el pago se hace tras la aprobación."],
 ["¿La valoración es el precio final?","No. Toda valoración aquí es un estimado preliminar. El precio final se confirma cuando verifiquemos tu documentación y una muestra de tus datos."],
 ["¿Qué pasa si mi muestra no coincide con lo declarado?","Entonces no hay trato. Esa verificación es la puerta de calidad, y protege a ambas partes."],
 ["¿Me quedo con mis datos?","Sí. Siempre conservas tu propia copia y puedes seguir usándola en tu negocio. Nosotros solo recibimos una copia."],
 ["¿Ya han cerrado tratos?","Todavía no — estamos lanzando ahora. Por eso cada número de esta página está marcado como estimado preliminar, y el pago solo se hace cuando se completa la puerta de calidad."]],
 conT:"Contacto",conS:"Habla con una persona de nuestro equipo.",conWa:"Escríbenos por WhatsApp",conWaMsg:"Hola, tengo una pregunta sobre DATA Patrimonio.",
 conFormT:"Envíanos un mensaje por email",fName:"Tu nombre (opcional)",fMsg:"Tu mensaje",conSend:"Enviar mensaje",conOk:"Gracias — tu mensaje quedó guardado y nuestro equipo te responderá a tu correo.",chatNote:"Más rápido: el botón de chat abajo a la derecha responde las preguntas más comunes al momento.",
 chatT:"Chatea con nosotros",chatOpen:"Chatea con nosotros",chatHello:"¡Hola! Puedo explicarte cómo funciona DATA Patrimonio: cómo compramos tus datos, la valoración, la puerta de calidad y la bóveda. ¿Qué te gustaría saber?",chatPh:"Escribe tu pregunta…",chatSend:"Enviar",chatWa:"Seguir por WhatsApp",chatEmail:"Enviar por email",chatEmailT:"Envía tu pregunta por email y te respondemos.",chatSent:"Enviado. Nuestro equipo te responderá a tu correo.",
 tabChats:"Chats",tabContact:"Mensajes",chatCols:["Sesión","Fecha","Idioma","Conversación"],contactCols:["Fecha","Nombre","Correo","Modalidad","Mensaje"],chatEmpty:"Sin chats todavía.",contactEmpty:"Sin mensajes por email todavía.",generalWord:"General"
});

/* price gate (Nov 25 2026, Miguel's direction; qualifier questionnaire
   Nov 26 2026): nobody sees the valuation until they leave name + email
   + company name AND answer the five qualifier questions; the lead is
   saved through /api/leads into the CRM leads table (and mirrored into
   the contact_messages the team panel already shows). */
Object.assign(T.en,{
 gateT:"Your valuation is ready",gateS:"To see your valuation, leave us your name, your company and your email, and answer five quick questions — we'll send you the next steps there too.",
 gateName:"Your name",gateCompany:"Company name",gateWa:"WhatsApp (optional)",gateBtn:"See my valuation →",gateNote:"No spam and no commitment. Your information stays private and secure.",
 gateErrName:"Please tell us your name.",gateErrCompany:"Please tell us your company name.",gateWaReq:"WhatsApp / phone",gateErrPhone:"Please add a real phone number (10-15 digits) so our team can reach you.",gateLead:"Valuation lead — captured at the price gate (before the estimate was shown)",
 qIndustry:"What industry is your company in?",qAuthority:"Can you approve data-sharing decisions for your company?",qEmpBand:"How many employees?",qYearsBand:"How many years in operation?",qPosition:"What is your position?",
 gateErrQual:"Please answer all five questions so our team can prepare for your call."
});
/* email verification at the gate + paperwork receipt (Nov 30 2026,
   Miguel's order): the email is proven at the front door, and the
   finished paperwork answers back on screen AND by email. */
Object.assign(T.en,{
 verifyT:"Confirm your email",
 verifyS:e=>`We just sent a confirmation email to ${e} from hola@dataismoney.ai. Tap the link in that email — this page continues by itself. Or enter the 6-digit code from the email here:`,
 verifyCodePh:"6-digit code",verifyCodeBtn:"Confirm code",verifyResend:"Resend the email",verifyContinue:"I've confirmed — continue →",
 verifyWaiting:"Waiting for your confirmation…",verifyErrCode:"That code doesn't match — check the email and try again.",
 verifyExpired:"That confirmation expired. We'll send a fresh one — check your inbox again.",
 verifyAgain:"Please confirm your email to continue — we sent a fresh confirmation email.",
 emailVerifiedNote:"✓ Confirmed at the valuation step.",
 confT:"✓ We received your paperwork",
 confWhat:c=>`What we received: your signed purchase-intent record and your confirmed data manifest for ${c}, with your screening answers. Keep your folio — it is your reference for everything that follows.`,
 confEmailSent:e=>`A confirmation email was sent to ${e} — that email is your receipt.`,
 confEmailQueued:e=>`A confirmation email is on its way to ${e} — that email is your receipt.`
});
Object.assign(T.es,{
 verifyT:"Confirma tu correo",
 verifyS:e=>`Te acabamos de enviar un correo de confirmación a ${e} desde hola@dataismoney.ai. Toca el enlace de ese correo — esta página continúa sola. O escribe aquí el código de 6 dígitos del correo:`,
 verifyCodePh:"Código de 6 dígitos",verifyCodeBtn:"Confirmar código",verifyResend:"Reenviar el correo",verifyContinue:"Ya confirmé — continuar →",
 verifyWaiting:"Esperando tu confirmación…",verifyErrCode:"Ese código no coincide — revisa el correo e intenta de nuevo.",
 verifyExpired:"Esa confirmación venció. Te enviamos una nueva — revisa tu correo otra vez.",
 verifyAgain:"Por favor confirma tu correo para continuar — te enviamos un correo de confirmación nuevo.",
 emailVerifiedNote:"✓ Confirmado en el paso de valoración.",
 confT:"✓ Recibimos tu documentación",
 confWhat:c=>`Lo que recibimos: tu registro firmado de intención de compra y tu manifiesto de datos confirmado de ${c}, con tus respuestas de la valoración. Guarda tu folio — es tu referencia para todo lo que sigue.`,
 confEmailSent:e=>`Te enviamos un correo de confirmación a ${e} — ese correo es tu comprobante.`,
 confEmailQueued:e=>`Un correo de confirmación va en camino a ${e} — ese correo es tu comprobante.`
});
Object.assign(T.es,{
 gateT:"Tu valoración está lista",gateS:"Para ver tu valoración, déjanos tu nombre, tu empresa y tu correo, y responde cinco preguntas rápidas — ahí te enviamos también los siguientes pasos.",
 gateName:"Tu nombre",gateCompany:"Nombre de la empresa",gateWa:"WhatsApp (opcional)",gateBtn:"Ver mi valoración →",gateNote:"Sin spam y sin compromiso. Tu información se mantiene privada y segura.",
 gateErrName:"Por favor, dinos tu nombre.",gateErrCompany:"Por favor, dinos el nombre de tu empresa.",gateWaReq:"WhatsApp / teléfono",gateErrPhone:"Por favor agrega un número de teléfono real (10-15 dígitos) para que nuestro equipo pueda contactarte.",gateLead:"Lead de valoración — captado en la puerta del precio (antes de mostrar el estimado)",
 qIndustry:"¿En qué industria está tu empresa?",qAuthority:"¿Puedes aprobar las decisiones de compartir datos de tu empresa?",qEmpBand:"¿Cuántos empleados?",qYearsBand:"¿Cuántos años lleva operando?",qPosition:"¿Cuál es tu puesto?",
 gateErrQual:"Por favor responde las cinco preguntas para que nuestro equipo se prepare para tu llamada."
});

/* appointment booking (Nov 25 2026, Miguel's direction): the step right
   after the valuation. Campaign ads point at the screening; the flow
   ends by booking the call. The meeting IS a Zoom video call and the
   step says so up front (Nov 26 2026). The Zoom join link itself is
   NEVER shown here — it follows by email once the team creates the
   meeting from the panel (no fake links). */
Object.assign(T.en,{
 bkNext:"Book your appointment →",bkContactL:"We'll contact you at:",bkDayL:"Choose a day",bkWinL:"Your Zoom time",
 bkZoomNote:"This appointment is a Zoom video call with our team — one daily slot: 2:00 PM ET, Monday to Friday (30 minutes). Your join link will be emailed to you before the appointment.",
 bkMorning:"Morning",bkMorningH:"9:00 AM – 12:00 PM ET",bkAfternoon:"Zoom call",bkAfternoonH:"2:00 PM ET · 30 min",
 bkNoteL:"Anything we should know? (optional)",bkNotePh:"For example: the best number to reach you, or what you'd like to cover on the call…",
 bkConfirm:"Confirm my appointment",bkSkip:"Continue without an appointment",bkErrPick:"Choose a day first.",
 bkDoneT:"Appointment request received — pending confirmation",bkFor:"Your Zoom call:",
 bkDoneP:"Status: pending team confirmation. Your appointment is a Zoom video call. We just emailed you this confirmation for your records, and your Zoom join link will arrive by email once our team confirms your appointment.",
 bkContinue:"Continue to the agreement",
 tabBookings:"Appointments",bkCols:["Booked","Appointment","Name","Email","WhatsApp","Company profile","Estimate","Status","Zoom","Note"],bkEmpty:"No appointments yet. Bookings appear here the moment a seller reserves a slot.",
 bkZoomBtn:"Create Zoom",bkZoomFor:"Invitees: Gil, Tyler, Miguel",
 tabCRM:"CRM",crmCols:["Score","Folio","Company","Contact","Phone","Email","Industry","Employees","Years","Worth shown","Booking","Received"],crmShow:"Show",crmAllScores:"All scores",crmLow:"7 & below",crmSortL:"Sort",crmSortScore:"Score - highest first",crmSortDate:"Newest first",crmBooked:"Booked",crmNotBooked:"Not booked",crmEmpty:"No leads yet. Screened leads appear here the moment they come in.",
 tabLeads:"Leads",leadCols:["Received","Score","Name","Company","WhatsApp / Phone","Email","Industry","Can approve?","Employees","Years","Position","Source","Assigned to","Status"],leadEmpty:"No leads yet. Funnel and ad-form leads appear here the moment they come in.",leadUnassigned:"Unassigned"
});
Object.assign(T.es,{
 bkNext:"Reserva tu cita →",bkContactL:"Te contactamos en:",bkDayL:"Elige un día",bkWinL:"Tu hora de Zoom",
 bkZoomNote:"Esta cita es una videollamada por Zoom con nuestro equipo — un solo horario diario: 2:00 PM ET, de lunes a viernes (30 minutos). El enlace para unirte te llega por correo antes de la cita.",
 bkMorning:"Mañana",bkMorningH:"9:00 AM – 12:00 PM ET",bkAfternoon:"Llamada por Zoom",bkAfternoonH:"2:00 PM ET · 30 min",
 bkNoteL:"¿Algo que debamos saber? (opcional)",bkNotePh:"Por ejemplo: el mejor número para llamarte, o qué quieres cubrir en la llamada…",
 bkConfirm:"Confirmar mi cita",bkSkip:"Continuar sin cita",bkErrPick:"Primero elige un día.",
 bkDoneT:"Solicitud de cita recibida — pendiente de confirmación",bkFor:"Tu llamada por Zoom:",
 bkDoneP:"Estado: pendiente de confirmación del equipo. Tu cita es una videollamada por Zoom. Te acabamos de enviar esta confirmación por correo para tu registro, y el enlace de Zoom te llegará por correo cuando nuestro equipo confirme tu cita.",
 bkContinue:"Continuar al contrato",
 tabBookings:"Citas",bkCols:["Reservada","Cita","Nombre","Correo","WhatsApp","Perfil de la empresa","Estimado","Estado","Zoom","Nota"],bkEmpty:"Sin citas todavía. Las reservas aparecen aquí en cuanto un vendedor aparta su horario.",
 bkZoomBtn:"Crear Zoom",bkZoomFor:"Invitados: Gil, Tyler, Miguel",
 tabCRM:"CRM",crmCols:["Puntaje","Folio","Empresa","Contacto","Teléfono","Correo","Industria","Empleados","Años","Valor mostrado","Cita","Recibido"],crmShow:"Mostrar",crmAllScores:"Todos los puntajes",crmLow:"7 o menos",crmSortL:"Ordenar",crmSortScore:"Puntaje - mayor primero",crmSortDate:"Más recientes primero",crmBooked:"Reservada",crmNotBooked:"Sin reservar",crmEmpty:"Sin leads todavía. Los leads evaluados aparecen aquí en cuanto llegan.",
 tabLeads:"Leads",leadCols:["Recibido","Puntaje","Nombre","Empresa","WhatsApp / Teléfono","Correo","Industria","¿Puede aprobar?","Empleados","Años","Puesto","Origen","Asignado a","Estado"],leadEmpty:"Sin leads todavía. Los leads del embudo y de los anuncios aparecen aquí en cuanto llegan.",leadUnassigned:"Sin asignar"
});

/* ---- DATA Affiliate Program (Idea #16, Nov 30 2026) ----
   Miguel's copy, approved on the call: direct, confident, money-
   first. PUBLIC COPY RULE (Miguel, Dec 1 2026, supersedes the
   Nov 30 wording): public surfaces state ONLY the affiliate's
   own 5% — earned only when a deal closes and DATA has been
   paid. The seller/DATA split is internal and is NEVER stated
   publicly. */
Object.assign(T.en, {
 affH1:"Your network is worth money. We pay you for it.",
 affSub:"Every business is sitting on years of emails, invoices, photos and records — data that AI companies pay real money for. Send business owners to us with your personal link. When their deal closes, you get paid.",
 affHowT:"How it works",
 affSteps:["Create your free account and pick your personal code.","Share your link anywhere.","When a deal closes and we're paid, your commission lands in your dashboard. Paid monthly."],
 affSplitT:"What you earn",
 affSplit:"You earn 5% of what DATA receives on every closed deal that comes through your link — earned only when the deal closes and DATA has been paid. Real money on real closings, not clicks, not views.",
 affPromise:"Your referrals are stamped to your code permanently. First touch, forever yours. No games, no commission on anything that doesn't close.",
 affCta:"Get my affiliate code",
 affFtc:"Affiliate disclosure: if you share your link, disclose your relationship — use #ad and tell people you earn a commission when a deal closes. The FTC requires it, and so do we.",
 affName:"Your name", affEmail:"Email", affPass:"Password (10+ characters)", affCode:"Your personal code (optional — we'll generate one)", affCodeHint:"4–20 letters, numbers, dashes or underscores. This becomes your link.",
 affSignup:"Create my account", affLogin:"Sign in", affHave:"Already an affiliate?", affNew:"New here?",
 affYourCode:"Your code", affYourLink:"Your tracked link", affCopy:"Copy link", affCopied:"Copied",
 affLeads:"Referred leads", affClosed:"Closed deals", affAccrued:"Accrued", affPayable:"Payable", affPaid:"Paid out",
 affRecentLeads:"Your referred leads", affPayouts:"Payouts", affLogout:"Sign out",
 affErrCode:"That code can't be used — pick another.", affErrGeneric:"Something went wrong. Try again.",
 affW9:"Payouts are reported: a W-9 is required before your first payout, and commissions are paid monthly.",
 admTabAff:"Affiliates", admAffTitle:"Affiliates", admAffEmpty:"No affiliates yet. Affiliates appear here when they create their account on the affiliate page.",
 admTabPipe:"Pipeline", admPipeTitle:"Seller pipeline", admPipeEmpty:"No sellers in the pipeline yet. A seller appears here the moment their account opens a pipeline record.",
 admPipeCols:["Seller","Email","Ref","Updated"], admPipeStages:["Application","Data Details","Agreement","Connect","Extraction","Payout"],
 admPipeExtStatus:"Extraction status", admPipeExtNote:"Extraction note", admPipePayStatus:"Payout status", admPipePayNote:"Payout note",
 admPipeSave:"Save status", admPipeSaved:"Saved — the seller sees this now, and the update email is queued.",
 admPipeDone:"Done", admPipeCurrent:"Current", admPipeLocked:"Locked",
 admTabAppr:"Approvals", admApprTitle:"Account approvals", admApprOn:"Approval is ON: new seller and referrer signups wait here until a person approves them.", admApprOff:"Approval is OFF: signups are active right away, as today. Turning it on is Miguel's decision.",
 admApprEmpty:"Nothing waiting for approval.", admApprCols:["Type","Name","Email","Requested"], admApprApprove:"Approve", admApprDecline:"Decline", admApprNote:"Note (optional)",
 admAffDocs:"Paperwork", admAffDocsEmpty:"No documents on file for this referrer yet.", admAffDocKind:"Kind", admAffDocTitle:"Title", admAffDocVersion:"Version (optional)", admAffDocNote:"Note (optional)", admAffDocBody:"Document text (only for issued paper the referrer must read — e.g. the final agreement)", admAffDocAdd:"File document", admAffDocAccepted:"Accepted",
 admAffCols:["Code","Name","Email","Leads","Closed","Accrued","Payable","Paid","Joined"],
 admAffBack:"← All affiliates", admAffLeads:"Stamped leads", admAffDeals:"Closed deals", admAffAccruals:"Accrual ledger", admAffPayouts:"Payouts",
 admAffClose:"Mark a deal closed + DATA paid", admAffAmount:"Amount DATA received ($)", admAffPaidAt:"Date DATA was paid", admAffNote:"Note (optional)", admAffCloseBtn:"Close deal & accrue commission",
 admAffPayoutMonth:"Payout month (YYYY-MM)", admAffPayoutBtn:"Bundle month into a payout", admAffPayBtn:"Mark paid",
 admAffDeactivated:"Deactivated", admAffDeactivate:"Deactivate affiliate", admAffReactivate:"Reactivate affiliate",
 admAffNoLeads:"No stamped leads yet.", admAffNoDeals:"No closed deals yet — no commission accrues before a deal closes and DATA is paid.",
 admAffGross:"Gross", admAffSeller:"Seller 60%", admAffData:"DATA 40%", admAffCut:"Affiliate 5", admAffNet:"DATA net 35%",
});
Object.assign(T.es, {
 affH1:"Tu red vale dinero. Te pagamos por ella.",
 affSub:"Toda empresa guarda años de correos, facturas, fotos y registros — datos por los que las empresas de IA pagan dinero real. Envíanos dueños de empresas con tu enlace personal. Cuando su trato se cierra, te pagan a ti.",
 affHowT:"Cómo funciona",
 affSteps:["Crea tu cuenta gratis y elige tu código personal.","Comparte tu enlace donde quieras.","Cuando un trato se cierra y nos pagan, tu comisión llega a tu panel. Pago mensual."],
 affSplitT:"Lo que ganas",
 affSplit:"Ganas el 5% de lo que DATA recibe en cada trato cerrado que llegue por tu enlace — se gana solo cuando el trato cierra y DATA ha recibido el pago. Dinero real en cierres reales, no clics, no vistas.",
 affPromise:"Tus referidos quedan sellados a tu código para siempre. Primer contacto, tuyos para siempre. Sin juegos, sin comisión por nada que no se cierre.",
 affCta:"Quiero mi código de afiliado",
 affFtc:"Divulgación de afiliado: si compartes tu enlace, divulga tu relación — usa #ad y di que ganas una comisión cuando un trato se cierra. La FTC lo exige, y nosotros también.",
 affName:"Tu nombre", affEmail:"Correo", affPass:"Contraseña (10+ caracteres)", affCode:"Tu código personal (opcional — generamos uno)", affCodeHint:"4–20 letras, números, guiones o guiones bajos. Será tu enlace.",
 affSignup:"Crear mi cuenta", affLogin:"Entrar", affHave:"¿Ya eres afiliado?", affNew:"¿Nuevo aquí?",
 affYourCode:"Tu código", affYourLink:"Tu enlace con seguimiento", affCopy:"Copiar enlace", affCopied:"Copiado",
 affLeads:"Leads referidos", affClosed:"Tratos cerrados", affAccrued:"Acumulado", affPayable:"Por pagar", affPaid:"Pagado",
 affRecentLeads:"Tus leads referidos", affPayouts:"Pagos", affLogout:"Salir",
 affErrCode:"Ese código no se puede usar — elige otro.", affErrGeneric:"Algo salió mal. Inténtalo de nuevo.",
 affW9:"Los pagos se reportan: se requiere un W-9 antes de tu primer pago, y las comisiones se pagan mensualmente.",
 admTabAff:"Afiliados", admAffTitle:"Afiliados", admAffEmpty:"Sin afiliados todavía. Los afiliados aparecen aquí cuando crean su cuenta en la página de afiliados.",
 admTabPipe:"Pipeline", admPipeTitle:"Pipeline de vendedores", admPipeEmpty:"Todavía no hay vendedores en el pipeline. Un vendedor aparece aquí en cuanto su cuenta abre un registro.",
 admPipeCols:["Vendedor","Correo","Ref","Actualizado"], admPipeStages:["Aplicación","Detalles de datos","Acuerdo","Conectar","Extracción","Pago"],
 admPipeExtStatus:"Estado de extracción", admPipeExtNote:"Nota de extracción", admPipePayStatus:"Estado de pago", admPipePayNote:"Nota de pago",
 admPipeSave:"Guardar estado", admPipeSaved:"Guardado — el vendedor lo ve ahora, y el correo de actualización está en cola.",
 admPipeDone:"Listo", admPipeCurrent:"Actual", admPipeLocked:"Bloqueado",
 admTabAppr:"Aprobaciones", admApprTitle:"Aprobación de cuentas", admApprOn:"La aprobación está ACTIVADA: los nuevos registros de vendedores y referentes esperan aquí hasta que una persona los apruebe.", admApprOff:"La aprobación está DESACTIVADA: los registros se activan de inmediato, como hoy. Activarla es decisión de Miguel.",
 admApprEmpty:"Nada esperando aprobación.", admApprCols:["Tipo","Nombre","Correo","Solicitado"], admApprApprove:"Aprobar", admApprDecline:"Rechazar", admApprNote:"Nota (opcional)",
 admAffDocs:"Documentos", admAffDocsEmpty:"Todavía no hay documentos en archivo para este referente.", admAffDocKind:"Tipo", admAffDocTitle:"Título", admAffDocVersion:"Versión (opcional)", admAffDocNote:"Nota (opcional)", admAffDocBody:"Texto del documento (solo para documentos emitidos que el referente debe leer — p. ej. el acuerdo final)", admAffDocAdd:"Archivar documento", admAffDocAccepted:"Aceptado",
 admAffCols:["Código","Nombre","Correo","Leads","Cerrados","Acumulado","Por pagar","Pagado","Desde"],
 admAffBack:"← Todos los afiliados", admAffLeads:"Leads sellados", admAffDeals:"Tratos cerrados", admAffAccruals:"Libro de comisiones", admAffPayouts:"Pagos",
 admAffClose:"Marcar un trato cerrado + DATA pagado", admAffAmount:"Monto que DATA recibió ($)", admAffPaidAt:"Fecha en que DATA recibió el pago", admAffNote:"Nota (opcional)", admAffCloseBtn:"Cerrar trato y acumular comisión",
 admAffPayoutMonth:"Mes de pago (YYYY-MM)", admAffPayoutBtn:"Agrupar el mes en un pago", admAffPayBtn:"Marcar pagado",
 admAffDeactivated:"Desactivado", admAffDeactivate:"Desactivar afiliado", admAffReactivate:"Reactivar afiliado",
 admAffNoLeads:"Sin leads sellados todavía.", admAffNoDeals:"Sin tratos cerrados todavía — ninguna comisión se acumula antes de que un trato se cierre y DATA reciba el pago.",
 admAffGross:"Bruto", admAffSeller:"Vendedor 60%", admAffData:"DATA 40%", admAffCut:"Afiliado 5", admAffNet:"DATA neto 35%",
});

/* ---- Customer login (Dec 2 2026, Miguel's order) ----
   The public Login tab (nav, after Contact) leads to /login: a
   branded customer sign-in, create-account, and forgot-password
   recovery over TWO channels — a reset link by email, or a code
   by text message to the phone on file. Copy lives here like
   every other word on the site. */
Object.assign(T.en,{
 custT:"Customer sign-in", custS:"Sign in to see your file with DATA Patrimonio — your folio, your status and your appointment.",
 custName:"Your name", custEmail:"Email", custPhone:"Phone / WhatsApp", custPass:"Password", custPassHint:"Password (10+ characters)",
 custLogin:"Sign in", custSignup:"Create my account", custHave:"Already have an account?", custNew:"New here?",
 custForgot:"Forgot your password?", custLogout:"Sign out",
 custForgotT:"Reset your password",
 custForgotS:"Tell us the email on your account and pick how you want to recover it: a reset link by email, or a code by text message to the phone on file.",
 custViaEmail:"Email me a reset link", custViaSms:"Text me a code",
 custSentEmail:"If that email has an account, the reset link is on its way. Check your inbox — the link works for 30 minutes.",
 custSentSms:p=>`If that email has an account, we texted a 6-digit code to the phone on file (${p}). It works for 30 minutes.`,
 custCodePh:"6-digit code", custNewPass:"New password", custResetBtn:"Set my new password",
 custCodeErr:"That code doesn't match — check the text message and try again.",
 custDoneT:"You're signed in", custFolio:"Your folio", custStatus:"File status", custCompany:"Company",
 custLead:"Your valuation request", custBooking:"Your appointment", custNone:"No file under this email yet — start your free valuation and it will appear here.",
 custStartVal:"Start my free valuation →", custErrGeneric:"Something went wrong. Try again.",
 custResetT:"Set a new password", custResetS:"Choose a new password for your DATA Patrimonio account.",
 custResetDone:"Your password is set. You're signed in.",
 custResetBad:"That reset link isn't valid or has expired — go back to sign-in and request a fresh one."
});
Object.assign(T.es,{
 custT:"Acceso de clientes", custS:"Entra para ver tu expediente con DATA Patrimonio — tu folio, tu estado y tu cita.",
 custName:"Tu nombre", custEmail:"Correo electrónico", custPhone:"Teléfono / WhatsApp", custPass:"Contraseña", custPassHint:"Contraseña (10+ caracteres)",
 custLogin:"Entrar", custSignup:"Crear mi cuenta", custHave:"¿Ya tienes una cuenta?", custNew:"¿Nuevo aquí?",
 custForgot:"¿Olvidaste tu contraseña?", custLogout:"Salir",
 custForgotT:"Restablece tu contraseña",
 custForgotS:"Dinos el correo de tu cuenta y elige cómo quieres recuperarla: un enlace de restablecimiento por correo, o un código por mensaje de texto al teléfono en tu expediente.",
 custViaEmail:"Enviarme el enlace por correo", custViaSms:"Enviarme un código por texto",
 custSentEmail:"Si ese correo tiene una cuenta, el enlace va en camino. Revisa tu correo — el enlace funciona por 30 minutos.",
 custSentSms:p=>`Si ese correo tiene una cuenta, enviamos un código de 6 dígitos por texto al teléfono en tu expediente (${p}). Funciona por 30 minutos.`,
 custCodePh:"Código de 6 dígitos", custNewPass:"Contraseña nueva", custResetBtn:"Guardar mi contraseña nueva",
 custCodeErr:"Ese código no coincide — revisa el mensaje de texto e intenta de nuevo.",
 custDoneT:"Ya entraste", custFolio:"Tu folio", custStatus:"Estado del expediente", custCompany:"Empresa",
 custLead:"Tu solicitud de valoración", custBooking:"Tu cita", custNone:"Todavía no hay un expediente con este correo — empieza tu valoración gratis y aparecerá aquí.",
 custStartVal:"Empezar mi valoración gratis →", custErrGeneric:"Algo salió mal. Inténtalo de nuevo.",
 custResetT:"Crea una contraseña nueva", custResetS:"Elige una contraseña nueva para tu cuenta de DATA Patrimonio.",
 custResetDone:"Tu contraseña quedó guardada. Ya entraste.",
 custResetBad:"Ese enlace no es válido o ya venció — vuelve a la página de acceso y pide uno nuevo."
});
