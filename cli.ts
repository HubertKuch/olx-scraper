import { describeSearch, parseSearch } from "./alerts.ts";
import { loadConfig, saveConfig, validateSearch } from "./storage.ts";

const HELP = `Użycie:
  node cli.ts dodaj iphone 13 od:500 do:1500 -etui
  node cli.ts dodaj ps5 od:800 okazje
  node cli.ts dodaj Rower "https://www.olx.pl/..." do:2000
  node cli.ts dodaj Mieszkanie "https://www.olx.pl/..." do:50000 -opis:syndyk
  node cli.ts lista
  node cli.ts usun 2`;

function run([command, ...args]: string[]) {
  const config = loadConfig();

  if (command === "dodaj" && args.length) {
    const search = parseSearch(args.join(" "));
    validateSearch(search);
    config.searches.push(search);
    saveConfig(config);
    console.log(`Dodane: ${describeSearch(search)}`);
  } else if (command === "lista") {
    config.searches.forEach((search, i) => console.log(`${i + 1}. ${describeSearch(search)}`));
    if (!config.searches.length) console.log("Nic nie obserwujesz.");
  } else if (command === "usun") {
    const [removed] = config.searches.splice(Number(args[0]) - 1 >= 0 ? Number(args[0]) - 1 : Infinity, 1);
    if (!removed) throw new Error("Podaj numer z listy, np. usun 2");
    saveConfig(config);
    console.log(`Usunięte: ${removed.name}`);
  } else {
    console.log(HELP);
  }
}

try {
  run(process.argv.slice(2));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
