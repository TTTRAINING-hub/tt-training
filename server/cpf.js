// cpf.js — Validação e máscara de CPF (uma conta por CPF).
//
// Guardamos só os 11 dígitos. O CPF inteiro nunca é exposto em tela:
// para o próprio dono da conta mostramos no máximo a forma mascarada.

function cpfDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

// Valida os dois dígitos verificadores (algoritmo oficial da Receita).
function isValidCpf(value) {
  const cpf = cpfDigits(value);
  if (cpf.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false; // 111.111.111-11 etc.
  for (const pos of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < pos; i++) sum += Number(cpf[i]) * (pos + 1 - i);
    const check = ((sum * 10) % 11) % 10;
    if (check !== Number(cpf[pos])) return false;
  }
  return true;
}

// Forma mascarada para o próprio dono: ***.***.***-25 (só os 2 últimos).
function maskCpf(value) {
  const cpf = cpfDigits(value);
  if (cpf.length !== 11) return null;
  return `***.***.***-${cpf.slice(9)}`;
}

module.exports = { cpfDigits, isValidCpf, maskCpf };
