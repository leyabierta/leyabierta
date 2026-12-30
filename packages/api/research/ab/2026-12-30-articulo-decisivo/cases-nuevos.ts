/**
 * Second article-level gold set for the "decisive article" eval.
 *
 * Written without looking at the search system or its results, on topics that
 * are not in `cases.ts`. `articles` lists the articles strictly needed for a
 * correct answer. The comment above each case lists the facts that answer must
 * contain, taken from the consolidated BOE text in force on 2026-12-30.
 *
 * Three of the gold articles changed late in 2026 (ET arts. 34 and 37 by RDL
 * 42/2026, LAU art. 25 by RDL 29/2026). A copy of the corpus may still hold the
 * earlier wording, so the facts below for those cases do not rely on the parts
 * that changed.
 *
 * No longer held out: the final synthesis prompt was adjusted after reading the
 * answers to these questions. Write new ones to measure the next change.
 */

import type { GoldCase } from "./cases";

const ET = "BOE-A-2015-11430";
const LAU = "BOE-A-1994-26003";
const LPH = "BOE-A-1960-10906";
const TRAFICO = "BOE-A-2015-11722";
const CC = "BOE-A-1889-4763";
const LGSS = "BOE-A-2015-11724";
const LGDCU = "BOE-A-2007-20555";
const LOPDGDD = "BOE-A-2018-16673";
const LGT = "BOE-A-2003-23186";
const LPAC = "BOE-A-2015-10565";
const VICTIMA = "BOE-A-2015-4606";
const PACIENTE = "BOE-A-2002-22188";
const LORPM = "BOE-A-2000-641";
const MOROSIDAD = "BOE-A-2004-21830";

export const NEW_CASES: GoldCase[] = [
	// - Reducción de jornada por cuidar a un menor de doce años: diaria, entre un
	//   octavo y la mitad, con disminución proporcional del salario (37.6).
	// - El horario lo concreta la persona trabajadora dentro de su jornada
	//   ordinaria; preaviso de quince días o el del convenio (37.7).
	// - Alternativa: adaptación de jornada (hasta que el hijo cumpla doce años),
	//   razonable y proporcionada; negociación de quince días como máximo y se
	//   presume concedida si no hay oposición motivada expresa; la negativa debe
	//   motivarse con razones objetivas (34.8).
	{
		id: "n01-salir-antes-hijo",
		question:
			"Tengo un niño de 8 años y necesito salir antes del trabajo para recogerlo del cole. ¿Me pueden decir que no? ¿Y me bajan el sueldo?",
		articles: [`${ET}:a37`, `${ET}:a34`],
	},
	// - El inquilino tiene derecho de adquisición preferente; tanteo en treinta
	//   días naturales desde la notificación fehaciente de la venta (25.2).
	// - Retracto si no se le avisó o el precio real fue inferior: treinta días
	//   naturales desde la notificación del comprador (25.3).
	// - Quien compra se subroga en el alquiler durante los cinco primeros años
	//   del contrato, o siete si el casero anterior era persona jurídica (14).
	{
		id: "n02-venta-piso-alquilado",
		question:
			"El dueño del piso donde vivo de alquiler lo quiere vender. ¿Tengo preferencia para comprarlo yo? Y si lo compra otra persona, ¿me tengo que ir?",
		articles: [`${LAU}:a25`, `${LAU}:a14`],
	},
	// - El presidente requiere la cesación inmediata, a iniciativa propia o de
	//   cualquier propietario u ocupante (7.2).
	// - Si persiste, con autorización de la Junta, acción de cesación por juicio
	//   ordinario; el juez puede ordenar la cesación cautelar.
	// - La sentencia puede privar del uso de la vivienda hasta tres años; si no es
	//   el propietario, extinguir sus derechos y ordenar el lanzamiento.
	{
		id: "n03-vecino-ruido",
		question:
			"El vecino del tercero pone la música a tope casi todas las noches y ya no podemos más. ¿Qué puede hacer la comunidad? ¿Le pueden llegar a echar de su casa?",
		articles: [`${LPH}:aseptimo`],
	},
	// - Pago en veinte días naturales: reducción del 50 por ciento (94).
	// - Se renuncia a alegaciones; se agota la vía administrativa y solo cabe
	//   recurso contencioso-administrativo (94).
	// - Sin pago ni alegaciones en veinte días, la denuncia vale como resolución
	//   en los casos del 95.4 (leves siempre; graves según cómo se notificaron) y
	//   la sanción se puede ejecutar a los treinta días naturales.
	{
		id: "n04-multa-trafico",
		question:
			"Me han puesto una multa de tráfico. Si la pago enseguida, ¿cuánto me descuentan y puedo recurrirla después? ¿Y qué pasa si paso del tema?",
		articles: [`${TRAFICO}:a94`, `${TRAFICO}:a95`],
	},
	// - Aceptando pura y simplemente se responde de las cargas de la herencia
	//   también con los bienes propios (1003).
	// - A beneficio de inventario solo se pagan las deudas hasta donde alcancen
	//   los bienes de la herencia y no se confunden los patrimonios (1023).
	// - La renuncia debe hacerse ante Notario en instrumento público (1008).
	{
		id: "n05-herencia-con-deudas",
		question:
			"Mi tía me ha dejado de heredero pero parece que tenía muchas deudas. ¿Tendría que pagarlas con mi dinero? ¿Puedo renunciar o hay forma de aceptar sin arriesgar lo mío?",
		articles: [`${CC}:art1003`, `${CC}:art1023`, `${CC}:art1008`],
	},
	// - Divorcio de mutuo acuerdo con convenio regulador ante el letrado de la
	//   Administración de Justicia o en escritura ante Notario (87).
	// - Deben haber pasado tres meses desde la boda (82.1, al que remite el 87).
	// - Intervienen en persona y asistidos por letrado en ejercicio (82.1).
	{
		id: "n06-divorcio-sin-juicio",
		question:
			"Mi mujer y yo nos queremos divorciar, estamos de acuerdo en todo y no tenemos hijos. ¿Hace falta ir a juicio? ¿Cuánto hay que llevar casados?",
		articles: [`${CC}:art87`, `${CC}:art82`],
	},
	// - La duración depende de lo cotizado en los seis años anteriores; de 1.440 a
	//   1.619 días corresponden 480 días (269).
	// - Base reguladora: promedio de los últimos ciento ochenta días cotizados.
	// - 70 por ciento los primeros ciento ochenta días y 60 por ciento desde el
	//   181; máximo del 175 por ciento del IPREM, 200 o 225 con hijos (270).
	{
		id: "n07-paro",
		question:
			"Me han echado después de cuatro años en la misma empresa. ¿Cuánto tiempo me toca de paro y cuánto voy a cobrar?",
		articles: [`${LGSS}:a269`, `${LGSS}:a270`],
	},
	// - Con circunstancias inevitables y extraordinarias en el destino que afecten
	//   de forma significativa: sin penalización y reembolso completo, sin
	//   compensación adicional (160.2).
	// - Sin ese motivo se puede resolver antes del inicio pagando una penalización
	//   adecuada y justificable (160.1).
	// - Devolución en catorce días naturales como máximo (160.4).
	{
		id: "n08-viaje-organizado",
		question:
			"Reservamos un viaje organizado con vuelo y hotel y ha habido un terremoto en la zona. ¿Podemos anularlo sin perder el dinero? ¿Y si anulamos simplemente porque ya no nos apetece ir?",
		articles: [`${LGDCU}:a160`],
	},
	// - La empresa puede usar las cámaras para controlar el trabajo, pero debe
	//   informar antes, de forma expresa, clara y concisa (89.1).
	// - Si captan un acto ilícito flagrante, basta con que hubiera al menos el
	//   cartel informativo del art. 22.4.
	// - Nunca en vestuarios, aseos, comedores y lugares de descanso (89.2).
	{
		id: "n09-camaras-trabajo",
		question:
			"En la tienda donde trabajo han puesto cámaras. ¿Pueden usarlas para vigilarme sin decirme nada? ¿Y pueden poner una en el vestuario?",
		articles: [`${LOPDGDD}:a8-11`],
	},
	// - Sin requerimiento previo hay recargo del 1 por ciento más otro 1 por
	//   ciento por cada mes completo de retraso; pasados 12 meses, 15 por ciento
	//   más intereses de demora. El recargo excluye las sanciones (27.2).
	// - El recargo se reduce un 25 por ciento si se ingresa en plazo (27.5).
	// - Se puede pedir aplazamiento o fraccionamiento si la situación económica
	//   impide pagar de forma transitoria (65.1).
	{
		id: "n10-renta-fuera-de-plazo",
		question:
			"Se me pasó el plazo de la declaración de la renta y me sale a pagar. Hacienda todavía no me ha dicho nada, ¿cuánto me van a cobrar de más si la presento ahora? ¿Y puedo pagarlo a plazos?",
		articles: [`${LGT}:a27`, `${LGT}:a65`],
	},
	// - Plazo máximo para resolver: el de la norma del procedimiento, no más de
	//   seis meses salvo ley o derecho de la UE; si no fija ninguno, tres meses
	//   (21).
	// - En solicitudes del interesado el silencio es estimatorio como regla, con
	//   excepciones (ley en contra, derecho de petición, dominio o servicio
	//   público, medio ambiente, responsabilidad patrimonial, recursos) (24.1).
	{
		id: "n11-administracion-no-contesta",
		question:
			"Presenté una solicitud en el ayuntamiento hace cinco meses y no me han contestado nada. ¿Cuánto tiempo tienen? ¿Puedo dar por hecho que me lo han concedido?",
		articles: [`${LPAC}:a21`, `${LPAC}:a24`],
	},
	// - A toda víctima se le informa de la fecha, hora y lugar del juicio (7.1).
	// - Se le notifican la prisión, la puesta en libertad y la posible fuga del
	//   infractor, en principio por correo electrónico (7.1.c).
	// - En violencia de género se notifican sin pedirlo (7.3).
	{
		id: "n12-victima-avisos",
		question:
			"Denuncié al hombre que me agredió. Si lo meten en la cárcel y luego sale o se escapa, ¿me avisan? ¿Y me dirán cuándo es el juicio aunque yo no tenga abogado?",
		articles: [`${VICTIMA}:a7`],
	},
	// - Derecho a acceder a la historia clínica y obtener copia, también mediante
	//   representante (18.1 y 18.2).
	// - Límites: datos de terceros y anotaciones subjetivas (18.3).
	// - De un fallecido: acceden las personas vinculadas por razones familiares o
	//   de hecho, salvo prohibición expresa; no lo que afecte a su intimidad
	//   (18.4).
	{
		id: "n13-historia-clinica",
		question:
			"¿Puedo pedir una copia de mi historial médico? ¿Y puedo ver el de mi madre, que falleció el año pasado?",
		articles: [`${PACIENTE}:a18`],
	},
	// - La ley penal del menor se aplica a mayores de catorce y menores de
	//   dieciocho años (1.1).
	// - Los padres responden solidariamente de los daños con el menor; el juez
	//   puede moderarlo si no hubo dolo o negligencia grave suya (61.3).
	{
		id: "n14-menor-agresion",
		question:
			"Mi hijo de 15 años le ha dado un puñetazo a otro chico y le ha roto la nariz. ¿Le pueden juzgar siendo menor? ¿Y los gastos los tenemos que pagar sus padres?",
		articles: [`${LORPM}:a1`, `${LORPM}:a61`],
	},
	// - Sin plazo pactado, treinta días naturales; por pacto nunca más de sesenta
	//   (4).
	// - Los intereses corren automáticamente, sin avisar (5).
	// - Si no se pactó otro, tipo del BCE más ocho puntos (7).
	// - Además, 40 euros fijos y los costes de cobro acreditados que los superen
	//   (8).
	{
		id: "n15-autonomo-cobro-tarde",
		question:
			"Soy autónomo y una empresa me dice que ellos pagan las facturas a 90 días. ¿Eso es legal? Si se retrasan, ¿qué les puedo cobrar de más?",
		articles: [
			`${MOROSIDAD}:a4`,
			`${MOROSIDAD}:a5`,
			`${MOROSIDAD}:a7`,
			`${MOROSIDAD}:a8`,
		],
	},
	// - Declaración de fallecimiento a los diez años de las últimas noticias;
	//   cinco si al cumplirse ese plazo tendría 75 años; se cuentan desde el fin
	//   del año natural (193).
	// - Un año si desapareció en un riesgo de muerte por violencia y tres meses
	//   en caso de siniestro (193).
	// - Si reaparece recupera sus bienes como estén y el precio de los vendidos,
	//   pero no los frutos anteriores a su presencia (197).
	{
		id: "n16-desaparecido",
		question:
			"Mi hermano se marchó hace muchísimos años y no hemos vuelto a saber nada. ¿Cuándo se le puede dar por muerto? ¿Y si luego resulta que aparece?",
		articles: [`${CC}:art193`, `${CC}:art197`],
	},
];
