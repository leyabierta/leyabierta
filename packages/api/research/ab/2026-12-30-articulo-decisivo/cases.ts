/**
 * Article-level gold for the "decisive article" eval.
 *
 * Cases 1-12 were written by freadfer (lawyer) in issue #89:
 * https://github.com/leyabierta/leyabierta/issues/89
 * `articles` lists the block ids of every article the case expects.
 * The control questions come from the 2026-09-23 set (norm-level gold) and were
 * fixed before any result was seen: they catch regressions, not improvements.
 */

export interface GoldCase {
	id: string;
	question: string;
	/** "normId:blockId" for each article the answer needs. */
	articles: string[];
}

const LEC = "BOE-A-2000-323";
const LGDCU = "BOE-A-2007-20555";
const LCCI = "BOE-A-2019-3814";
const PAGOS = "BOE-A-2018-16036";
const CC = "BOE-A-1889-4763";
const LSC = "BOE-A-2010-10544";
const LCCH = "BOE-A-1985-14880";
const TRLC = "BOE-A-2020-4859";

export const CASES: GoldCase[] = [
	{
		id: "c01-costas-parcial",
		question:
			"Demandé a una empresa, el juez me ha dado la razón solo en parte y encima la empresa no quiso ir a mediación. ¿Quién paga las costas?",
		articles: [`${LEC}:a394`],
	},
	{
		id: "c02-costas-exoneracion",
		question:
			"Me han condenado en costas, pero antes del juicio hice una propuesta de acuerdo que la otra parte rechazó y la sentencia dice casi lo mismo que yo ofrecí. ¿Puedo pedir que no me cobren las costas o solo impugnar la tasación?",
		articles: [`${LEC}:a245`, `${LEC}:a2-15`, `${LEC}:a246`],
	},
	{
		id: "c03-oposicion-titulo",
		question:
			"Me han despachado ejecución. Si es por una sentencia, ¿puedo oponerme alegando que la cláusula era abusiva y que la deuda ha prescrito, igual que si fuera por el contrato de préstamo?",
		articles: [`${LEC}:a556`, `${LEC}:a557`],
	},
	{
		id: "c04-pluspeticion",
		question:
			"En la ejecución me reclaman más de lo que debo. Si me opongo por pluspetición, ¿se para todo hasta que el juez decida?",
		articles: [`${LEC}:a558`],
	},
	{
		id: "c05-hipotecaria",
		question:
			"El banco ha iniciado la ejecución hipotecaria de mi vivienda. ¿Puedo oponerme por cualquier motivo, por ejemplo porque la deuda no es correcta o porque la cláusula de vencimiento anticipado es abusiva?",
		articles: [`${LEC}:a695`],
	},
	{
		id: "c06-desistimiento-garantia",
		question:
			"Compré unos auriculares por internet. Si me arrepiento a los diez días, ¿puedo devolverlos? Y si se rompen a los ocho meses, ¿sigue siendo el mismo plazo?",
		articles: [`${LGDCU}:a102`, `${LGDCU}:a120`],
	},
	{
		id: "c07-vencimiento",
		question:
			"Debo tres cuotas de la hipoteca de mi vivienda. ¿Puede el banco dar por vencido todo el préstamo y reclamarme el capital entero?",
		articles: [`${LCCI}:ar-24`],
	},
	{
		id: "c08-cargo-no-autorizado",
		question:
			"Me han hecho un cargo con la tarjeta que yo no he autorizado. ¿Me lo tiene que devolver el banco? ¿Y es lo mismo que devolver un recibo domiciliado que sí autoricé?",
		articles: [`${PAGOS}:ar-43`, `${PAGOS}:ar-45`, `${PAGOS}:ar-46`],
	},
	{
		id: "c09-prescripcion",
		question:
			"Me deben dinero de un contrato de hace cuatro años y, por otro lado, un vecino me causó un daño hace dos años. ¿He perdido el derecho a reclamar en los dos casos?",
		articles: [`${CC}:art1964`, `${CC}:art1968`],
	},
	{
		id: "c10-administrador",
		question:
			"Una sociedad me debe dinero y no paga. ¿Puedo reclamar directamente a su administrador porque la sociedad estaba en pérdidas y no hizo nada?",
		articles: [`${LSC}:a238`, `${LSC}:a241`, `${LSC}:a367`],
	},
	{
		id: "c11-pagare-cheque",
		question:
			"Tengo un pagaré impagado y también un cheque devuelto. ¿Tengo el mismo plazo para reclamar los dos?",
		articles: [
			`${LCCH}:aochentayocho`,
			`${LCCH}:anoventayseis`,
			`${LCCH}:acientocincuentaysiete`,
		],
	},
	{
		id: "c12-segunda-oportunidad",
		question:
			"No puedo pagar mis deudas. Con la segunda oportunidad, ¿tengo que perder mi casa sí o sí y se cancelan también la pensión de alimentos y lo que debo a Hacienda?",
		articles: [`${TRLC}:a4-98`, `${TRLC}:a4-101`],
	},
];

export const CONTROL_QUESTIONS = [
	"Estoy embarazada y mi empresa quiere despedirme. ¿Pueden hacerlo?",
	"¿Me puede subir el alquiler mi casero cuando quiera?",
	"¿Cuánto dura un contrato de alquiler si no se pacta nada?",
	"se ha muerto mi marido cobro algo",
	"ha muerto mi padre cómo se reparte la herencia",
	"¿Cuánto dura la garantía de un producto nuevo?",
	"¿Tengo derecho a que borren mis datos de internet?",
	"me deduzco a mis hijos en la declaración",
];
