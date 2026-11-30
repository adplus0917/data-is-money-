// Builds the mock seller cloud used by the Door 1 e2e test:
//   mockcloud/Records/  the main corpus (clean, big, infected, fake-format, skipped-type)
//   mockcloud/Slow/     24 small files for the revocation-mid-pull test
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "mockcloud");
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(path.join(root, "Records", "sub"), { recursive: true });
fs.mkdirSync(path.join(root, "Slow"), { recursive: true });

fs.writeFileSync(path.join(root, "Records", "clientes.csv"),
  "Cliente,Proyecto,Monto\nCliente 1,Proyecto 1,1000\nCliente 2,Proyecto 2,2500\nCliente 3,Proyecto 3,3750\n");

// ~5 MiB of valid CSV text (text formats pass the ingest format check)
const line = "2023-01-15,INV-000000,Cliente Generico,Proyecto Generico,1234.56,USD,nota de registro\n";
const reps = Math.ceil((5 * 1024 * 1024) / line.length);
fs.writeFileSync(path.join(root, "Records", "big.csv"), "Fecha,Factura,Cliente,Proyecto,Monto,Moneda,Nota\n" + line.repeat(reps));

fs.writeFileSync(path.join(root, "Records", "eicar.txt"),
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");
fs.writeFileSync(path.join(root, "Records", "fake.pdf"), "esto no es un pdf de verdad, es texto plano con extension .pdf\n");
fs.writeFileSync(path.join(root, "Records", "sub", "notas.txt"), "Notas del proyecto: registros 2019-2023 completos.\n");
fs.writeFileSync(path.join(root, "Records", "archivo.exe"), Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]));

for (let i = 1; i <= 24; i++) {
  fs.writeFileSync(path.join(root, "Slow", `nota-${String(i).padStart(2, "0")}.txt`),
    (`registro lento ${i}\n` + "x".repeat(8000)));
}
const sizes = {};
for (const rel of ["Records/clientes.csv", "Records/big.csv", "Records/eicar.txt", "Records/fake.pdf", "Records/sub/notas.txt"]) {
  sizes[rel] = fs.statSync(path.join(root, rel)).size;
}
fs.writeFileSync(path.join(__dirname, "mockcloud-sizes.json"), JSON.stringify(sizes, null, 2));
console.log("mockcloud ready:", sizes);
