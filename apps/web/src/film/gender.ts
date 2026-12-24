/** Whether somebody sounds like a woman or a man. It is a guess for a rough voice, and the director changes it by saying so. */
export type Gender = "f" | "m";

const words = (all: string): ReadonlySet<string> => new Set(all.split(/\s+/));

/** First names that nearly always go one way. Alex, Sam, Jordan and the like are left out, because they say nothing. */
const NAMES: Readonly<Record<Gender, ReadonlySet<string>>> = {
  f: words(`abigail ada adele agnes alice alicia alison amanda amber amelia amy ana andrea angela anita ann anna anne annie april ashley audrey
    ava barbara beatrice becky bella bernadette beth betty beverly bonnie brenda bridget brittany camila carla carmen carol caroline carrie
    catherine cathy charlotte chloe christina christine cindy claire clara connie courtney crystal cynthia daisy danielle dawn debbie deborah
    debra denise diana diane dolores donna doris dorothy edith edna eileen elaine eleanor elena elizabeth ella ellen elsie emily emma erica
    esther ethel eva evelyn faye fiona flora florence frances gail gertrude gina gladys gloria grace greta gwen hannah harriet hazel heather
    heidi helen helena hilda holly ida ingrid irene iris isabel isabella ivy jackie jacqueline jane janet janice jasmine jeanne jennifer
    jenny jessica jill joan joanne josephine joyce judith judy julia julie june karen kate katherine kathleen kathy katie kayla kelly kristen
    lauren laura leah lena lillian lily linda lisa lois lorraine louise lucia lucille lucy lydia mabel madison maggie marcia margaret margo
    margot maria marie marilyn marjorie martha mary matilda maureen megan melanie melissa mia michelle mildred mindy minnie miranda miriam
    molly monica nadia nancy naomi natalie nicole nina nora norma olga olive olivia pamela patricia patty paula pauline pearl peggy penelope
    penny phyllis polly priya rachel rebecca regina renee rhonda rita roberta rosa rose rosemary ruby ruth sabrina sally samantha sandra sara
    sarah selma sharon sheila shirley sofia sonia sophia sophie stella stephanie sue susan suzanne sylvia tammy tanya teresa theresa tiffany
    tina ursula vanessa vera veronica victoria violet virginia vivian wanda wendy yolanda yvonne zoe`),
  m: words(`aaron abe abraham adam adrian ahmed al alan albert alejandro alfred allan allen andre andrew andy anthony antonio arnold arthur barry
    ben benjamin bernard bernie bert bill billy bob bobby boris brad bradley brandon brendan brent brett brian bruce bruno bryan burt caleb
    calvin carl carlos cecil cedric chad charles chester chuck clarence clark claude clifford clint clive clyde colin connor craig curtis
    cyrus dale damian dan daniel danny darren dave david dean dennis derek dexter diego dominic don donald doug douglas duane dwight earl ed
    eddie edgar edmund eduardo edward edwin eli elijah elliott elmer elon ernest ethan eugene felix fernando floyd francisco frank franklin
    fred frederick gary gavin gene geoffrey george gerald gilbert glenn gordon graham greg gregory gus guy hank harold harry harvey hector
    henry herbert herman homer horace howard hugh hugo ian igor isaac ivan jack jackson jacob jake james jason javier jeff jeffrey jeremy
    jerome jerry jesus jim jimmy joe joel joey john johnny jonathan jorge jose joseph josh joshua juan julian justin karl keith ken kenneth
    kevin kirk kurt kyle lance larry lawrence leon leonard leroy leo lester liam lloyd louis lucas luis luke malcolm manuel marcus mario mark
    marshall martin marty marvin matt matthew maurice max melvin michael miguel mike milton mitch mohamed morris nathan ned neil nicholas nick
    nigel noah norman oliver omar oscar oswald otis otto owen paddy pablo patrick paul pedro percy perry pete peter phil philip phillip ralph
    ramon randall randy raul ray raymond reggie rex ricardo richard rick ricky rob robert rodney roger roland ron ronald ross roy russell ryan
    salvatore scott sean sebastian sergio seth shane simon solomon spencer stan stanley stephen steve steven stewart stuart sven ted terrence
    theodore thomas tim timothy toby todd tom tommy tony travis trevor tyler vernon victor vince vincent vladimir wade wallace walter warren
    wayne wesley wilbur will willard william willie winston xavier zachary`),
};

/** What names and descriptions call somebody. */
const CALLED: Readonly<Record<Gender, ReadonlySet<string>>> = {
  f: words("actress aunt auntie bride daughter duchess girl girlfriend grandma grandmother granny heroine hostess lady ma madam mom momma mommy mother mrs ms mum niece nun princess queen sister stewardess waitress wife witch woman"),
  m: words("actor boy boyfriend bro brother businessman cowboy dad daddy dude duke father fireman gentleman grandfather grandpa groom handyman husband king lord mailman man mr nephew papa policeman prince salesman sir son uncle waiter wizard"),
};
const SHE = words("she her hers herself");
const HE = words("he him his himself");

const split = (text: string): string[] => text.toLowerCase().match(/[\p{L}]+/gu) ?? [];
const more = (f: number, m: number): Gender | undefined => (f > m ? "f" : m > f ? "m" : undefined);
const count = (all: readonly string[], known: ReadonlySet<string>): number => all.filter((word) => known.has(word)).length;

/**
 * What the sheet says about somebody comes first, then their name, and then the directions in their own lines. Nothing
 * when none of them is clear.
 */
export function genderOf(name: string, { sheet = "", directions = [] }: { sheet?: string; directions?: readonly string[] } = {}): Gender | undefined {
  const [about, called, does] = [split(sheet), split(name), split(directions.join(" "))];
  const bySheet = more(count(about, SHE), count(about, HE)) ?? more(count(about, CALLED.f), count(about, CALLED.m));
  // The first name decides. "Rose Miller" isn't about the miller.
  const known = called.find((word) => (["f", "m"] as const).some((one) => CALLED[one].has(word) || NAMES[one].has(word))) ?? "";
  const byName = more(count([known], CALLED.f) + count([known], NAMES.f), count([known], CALLED.m) + count([known], NAMES.m));
  return bySheet ?? byName ?? more(count(does, SHE), count(does, HE));
}
