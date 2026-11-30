/* =====================================================================
   Vendas e financeiro (visão de caixa)
   - Venda: itens + recebimentos (sinal, saldo, parcelas)
   - Recebimento: ao marcar como recebido, desconta a taxa da forma de pagamento
   - Despesas: avulsas e fixas (repetem todo mês), pró-labore separado
   ===================================================================== */
(function () {
  'use strict';
  const App = window.App;
  const { sb, estado, esc, moeda, numero, valorNum, toast, erro, abrirModal, campo, opcoes, opcoesLista, area } = App;

  const FORMAS = { pix: 'Pix', dinheiro: 'Dinheiro', debito: 'Débito', credito: 'Crédito', transferencia: 'Transferência', outro: 'Outro' };
  const ST_VENDA = { aberta: 'Em aberto', quitada: 'Quitada', cancelada: 'Cancelada' };
  const hojeISO = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const dataBR = (d) => (d ? new Date(d + 'T12:00').toLocaleDateString('pt-BR') : '-');
  const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

  // Taxa da forma de pagamento (Configurações > Formas de pagamento)
  function taxaDe(forma, parcelas) {
    const t = (estado.perfil && estado.perfil.taxas_pagamento) || {};
    if (forma === 'credito') {
      const lista = Array.isArray(t.credito) ? t.credito : [];
      const n = Math.max(1, Number(parcelas) || 1);
      return Number(lista[Math.min(n, lista.length) - 1] || 0);
    }
    return Number(t[forma] || 0);
  }
  function maxParcelas() { const t = (estado.perfil && estado.perfil.taxas_pagamento) || {}; return Math.max(1, (t.credito || []).length); }

  async function atualizarStatusVenda(vendaId) {
    const { data: recs } = await sb.from('recebimentos').select('status').eq('venda_id', vendaId);
    const { data: v } = await sb.from('vendas').select('status').eq('id', vendaId).single();
    if (!v || v.status === 'cancelada') return;
    const quitada = (recs || []).length > 0 && recs.every((r) => r.status === 'recebido');
    await sb.from('vendas').update({ status: quitada ? 'quitada' : 'aberta' }).eq('id', vendaId);
  }

  /* ---------------- Receber uma parcela ---------------- */
  function formReceber(rec, aoSalvar) {
    abrirModal({
      titulo: 'Registrar recebimento',
      textoSalvar: 'Confirmar recebimento',
      corpo: `
        <p style="margin:0 0 14px">${esc(rec.descricao || 'Parcela')} · <strong>${moeda(rec.valor)}</strong></p>
        <div class="grade g3">
          ${campo('Data', `<input type="date" name="recebido_em" value="${hojeISO()}">`)}
          ${campo('Forma', `<select name="forma">${opcoes(FORMAS, rec.forma || 'pix')}</select>`)}
          ${campo('Parcelas no cartão', `<select name="parcelas_cartao">${Array.from({ length: maxParcelas() }, (_, i) => `<option value="${i + 1}">${i + 1}x</option>`).join('')}</select>`, '', 'Só para crédito. As taxas vêm de Configurações > Formas de pagamento.')}
          ${campo('Valor recebido', `<div class="com-sufixo"><input type="number" step="any" name="valor" value="${rec.valor}"><span>R$</span></div>`)}
        </div>
        <div class="calculo" id="calc-rec" style="margin-top:14px"></div>`,
      aoAbrir: (form) => {
        const att = () => {
          const forma = form.forma.value, n = Number(form.parcelas_cartao.value), v = valorNum(form.valor.value) || 0;
          form.parcelas_cartao.closest('.campo').style.visibility = forma === 'credito' ? 'visible' : 'hidden';
          const tx = taxaDe(forma, n);
          document.getElementById('calc-rec').innerHTML = `Taxa: <strong>${numero(tx)}%</strong> (${moeda(v * tx / 100)}) · Você recebe <strong>${moeda(v - v * tx / 100)}</strong>`;
        };
        form.addEventListener('input', att); form.addEventListener('change', att); att();
      },
      aoSalvar: async (d) => {
        const forma = d.get('forma'), n = forma === 'credito' ? Number(d.get('parcelas_cartao')) : null;
        const valor = valorNum(d.get('valor')) || 0, tx = taxaDe(forma, n);
        const dados = { status: 'recebido', recebido_em: d.get('recebido_em') || hojeISO(), forma, parcelas_cartao: n, valor, taxa_pct: tx, valor_liquido: r2(valor - valor * tx / 100) };
        const r = await sb.from('recebimentos').update(dados).eq('id', rec.id);
        if (r.error) throw r.error;
        await atualizarStatusVenda(rec.venda_id);
        toast('Recebimento registrado.');
        aoSalvar && aoSalvar();
      }
    });
  }
  App.formReceber = formReceber;
  App.taxaDe = taxaDe;
  App.atualizarStatusVenda = atualizarStatusVenda;

  /* =================================================================
     Venda criada a partir da proposta aceita
     ================================================================= */
  App.criarVendaDaProposta = async function (propostaId) {
    const { data: ja } = await sb.from('vendas').select('id').eq('proposta_id', propostaId).maybeSingle();
    if (ja) return ja.id;
    const [{ data: p }, { data: itens }] = await Promise.all([
      sb.from('propostas').select('*').eq('id', propostaId).single(),
      sb.from('proposta_itens').select('*, projetos(nome)').eq('proposta_id', propostaId).order('ordem')
    ]);
    let escolhidos = itens || [];
    let total = Number(p.valor_total) || 0;
    const opcoesExist = [...new Set(escolhidos.map((i) => i.opcao).filter(Boolean))];
    if (opcoesExist.length > 1) {
      const op = (prompt(`A cliente escolheu qual opção? (${opcoesExist.join(', ')})`, opcoesExist[0]) || '').trim().toUpperCase();
      if (opcoesExist.includes(op)) {
        escolhidos = escolhidos.filter((i) => !i.opcao || i.opcao === op);
        if (!p.valor_unico) total = escolhidos.reduce((s, i) => s + Number(i.valor || 0), 0) + Number(p.deslocamento_valor || 0);
      }
    }
    const v = await sb.from('vendas').insert({ cliente_id: p.cliente_id, proposta_id: p.id, data: hojeISO(), descricao: `Proposta ${p.numero}`, valor_total: total }).select('id').single();
    if (v.error) throw v.error;
    const vid = v.data.id;
    if (escolhidos.length) {
      const linhas = escolhidos.map((i) => ({ venda_id: vid, projeto_id: i.projeto_id, descricao: (i.projetos && i.projetos.nome) || i.descricao_cliente, quantidade: 1, valor_unitario: p.valor_unico ? 0 : Number(i.valor || 0) }));
      if (p.valor_unico && linhas.length) linhas[0].valor_unitario = total;
      await sb.from('venda_itens').insert(linhas);
    }
    const sinal = Number((estado.perfil || {}).sinal_pct ?? 50);
    const recs = sinal > 0 && sinal < 100
      ? [{ venda_id: vid, numero: 1, descricao: `Sinal (${numero(sinal)}%)`, vencimento: hojeISO(), valor: r2(total * sinal / 100) }, { venda_id: vid, numero: 2, descricao: 'Saldo na entrega', vencimento: null, valor: r2(total - r2(total * sinal / 100)) }]
      : [{ venda_id: vid, numero: 1, descricao: 'Pagamento', vencimento: hojeISO(), valor: total }];
    await sb.from('recebimentos').insert(recs);
    return vid;
  };

  /* =================================================================
     Lista de vendas
     ================================================================= */
  App.paginas.vendas = async function () {
    const { data, error } = await sb.from('vendas').select('*, clientes(nome), recebimentos(valor, valor_liquido, status, forma, parcelas_cartao), venda_itens(quantidade)').order('data', { ascending: false }).order('criado_em', { ascending: false });
    if (error) throw error;
    const todas = data || [];
    const dia = estado.diaVendas || '';
    const lista = dia ? todas.filter((v) => v.data === dia) : todas;
    // Resumo do dia (vendas canceladas não contam)
    let resumo = '';
    if (dia) {
      const validas = lista.filter((v) => v.status !== 'cancelada');
      const total = validas.reduce((s, v) => s + Number(v.valor_total || 0), 0);
      const pecas = validas.reduce((s, v) => s + (v.venda_itens || []).reduce((a, i) => a + Number(i.quantidade || 0), 0), 0);
      const porForma = {};
      let aReceber = 0, liquido = 0;
      validas.forEach((v) => (v.recebimentos || []).forEach((r) => {
        if (r.status === 'recebido') { const k = FORMAS[r.forma] || 'Outro'; porForma[k] = (porForma[k] || 0) + Number(r.valor || 0); liquido += Number(r.valor_liquido ?? r.valor ?? 0); }
        else aReceber += Number(r.valor || 0);
      }));
      resumo = `<div class="resumo-venda" style="margin:0 0 16px">
        <div><div class="rot">Total vendido no dia</div><div class="val">${moeda(total)}</div></div>
        <div><div class="rot">Vendas</div><div class="val">${validas.length}</div></div>
        <div><div class="rot">Peças</div><div class="val">${numero(pecas, 0)}</div></div>
        <div><div class="rot">Você recebe (sem taxas)</div><div class="val">${moeda(liquido)}</div></div>
        ${aReceber ? `<div><div class="rot">Fica a receber</div><div class="val">${moeda(aReceber)}</div></div>` : ''}
        ${Object.entries(porForma).map(([k, v]) => `<div><div class="rot">${esc(k)}</div><div class="val">${moeda(v)}</div></div>`).join('')}
      </div>`;
    }
    area().innerHTML = `
      <div class="cabecalho"><div><h1>Vendas</h1><p>Tudo o que você vendeu e o que falta receber.</p></div>
        <a class="botao" href="#/venda/nova">+ Nova venda</a></div>
      <div class="filtro-dia">
        <div class="campo" style="margin:0"><label for="f-dia">Ver vendas do dia</label><input type="date" id="f-dia" value="${esc(dia)}"></div>
        <button type="button" class="botao sec peq" id="f-hoje">Hoje</button>
        ${dia ? '<button type="button" class="botao texto peq" id="f-todas">Ver todas</button>' : ''}
      </div>
      ${resumo}
      ${lista.length ? `<div class="tabela-rolagem"><table class="lista">
        <thead><tr><th>Data</th><th>Venda</th><th>Cliente</th><th>Status</th><th class="num">Total</th><th class="num">Recebido</th><th class="num">A receber</th></tr></thead>
        <tbody>${lista.map((v) => {
          const recs = v.recebimentos || [];
          const cancelada = v.status === 'cancelada';
          const recebido = recs.filter((r) => r.status === 'recebido').reduce((s, r) => s + Number(r.valor || 0), 0);
          const falta = recs.filter((r) => r.status === 'pendente').reduce((s, r) => s + Number(r.valor || 0), 0);
          return `<tr style="cursor:pointer" data-abrir="${v.id}" class="${cancelada ? 'inativo' : ''}">
            <td>${dataBR(v.data)}</td><td><strong>${esc(v.descricao || 'Venda')}</strong></td>
            <td>${esc((v.clientes && v.clientes.nome) || 'Consumidor final')}</td>
            <td><span class="selo status-${v.status}">${ST_VENDA[v.status]}</span></td>
            <td class="num">${cancelada ? `<s>${moeda(v.valor_total)}</s>` : moeda(v.valor_total)}</td><td class="num">${cancelada ? '-' : moeda(recebido)}</td><td class="num">${!cancelada && falta ? `<strong>${moeda(falta)}</strong>` : '-'}</td></tr>`;
        }).join('')}</tbody></table></div>`
      : dia ? '<div class="vazio">Nenhuma venda neste dia.</div>'
      : '<div class="vazio">Nenhuma venda ainda. Quando uma proposta for aceita, a venda aparece aqui sozinha. Vendas de feira ou Instagram você registra em <strong>Nova venda</strong> ou pelo <strong>Vender</strong> das peças prontas.</div>'}`;
    area().querySelectorAll('[data-abrir]').forEach((tr) => tr.addEventListener('click', () => { location.hash = '#/venda/' + tr.dataset.abrir; }));
    document.getElementById('f-dia').addEventListener('change', (e) => { estado.diaVendas = e.target.value || ''; App.paginas.vendas().catch(erro); });
    document.getElementById('f-hoje').addEventListener('click', () => { estado.diaVendas = hojeISO(); App.paginas.vendas().catch(erro); });
    const ft = document.getElementById('f-todas');
    if (ft) ft.addEventListener('click', () => { estado.diaVendas = ''; App.paginas.vendas().catch(erro); });
  };

  /* =================================================================
     Venda (nova ou editar)
     ================================================================= */
  App.paginas.venda = async function () {
    const id = location.hash.replace(/^#\/?/, '').split('/')[1];
    const [cli, pj, pc] = await Promise.all([
      sb.from('clientes').select('id, nome').eq('ativo', true).order('nome'),
      sb.from('projetos').select('id, nome, precificacoes(preco_final)').not('status', 'in', '(arquivado,em_criacao)').order('atualizado_em', { ascending: false }),
      sb.from('pecas').select('id, nome, variacao, preco_venda, preco_promocional, quantidade, fotos').eq('ativo', true).order('nome')
    ]);
    const clientes = cli.data || [], projetos = pj.data || [];
    estado.pecasVenda = pc.data || [];
    let ed;
    if (id === 'nova') {
      const doCarrinho = App.carrinho.itens();
      ed = { venda: { data: hojeISO(), status: 'aberta', cliente_id: null, descricao: '' }, itens: doCarrinho.length ? doCarrinho : [], desconto: { tipo: 'valor', valor: 0 },
        pags: [{ forma: 'pix', parcelas: 1, valor: 0, vencimento: null, auto: true }] };
      return desenharCheckout(ed, clientes, projetos);
    } else {
      const [v, it, rc] = await Promise.all([
        sb.from('vendas').select('*').eq('id', id).maybeSingle(),
        sb.from('venda_itens').select('*').eq('venda_id', id).order('criado_em'),
        sb.from('recebimentos').select('*').eq('venda_id', id).order('numero')
      ]);
      if (!v.data) { area().innerHTML = '<div class="vazio">Venda não encontrada.</div>'; return; }
      ed = { venda: v.data, itens: it.data || [], recs: rc.data || [] };
    }
    desenharVenda(ed, clientes, projetos);
  };

  function desenharVenda(ed, clientes, projetos) {
    const v = ed.venda;
    // desconto dado na venda toda (fica guardado na venda)
    const total = () => r2(ed.itens.reduce((s, i) => s + Number(i.quantidade || 0) * Number(i.valor_unitario || 0), 0) - Number(v.desconto || 0));
    const novo = !v.id;
    area().innerHTML = `
      <div class="cabecalho"><div><p style="margin:0 0 4px"><a href="#/vendas">← Vendas</a></p><h1>${novo ? 'Nova venda' : esc(v.descricao || 'Venda')}</h1>
        ${!novo ? `<p><span class="selo status-${v.status}">${ST_VENDA[v.status]}</span></p>` : ''}</div>
        <div class="acoes" style="margin:0">${!novo && v.status !== 'cancelada' ? '<button type="button" class="botao texto" id="bt-cancelar">Cancelar venda</button>' : ''}<button type="button" class="botao" id="bt-salvar-venda">Salvar venda</button></div></div>
      <section class="card">
        <h2>Venda</h2>
        <div class="grade g3" style="margin-top:12px">
          ${campo('Cliente', `<select id="v-cli"><option value="">Consumidor final</option>${opcoesLista(clientes, v.cliente_id)}<option value="__novo_cli">+ Cadastrar cliente novo...</option></select>`)}
          ${campo('Data da venda', `<input type="date" id="v-data" value="${esc(v.data)}">`)}
          ${campo('Descrição', `<input id="v-desc" value="${esc(v.descricao)}" placeholder="Ex.: Feira de domingo, pedido do Instagram">`)}
        </div>
      </section>
      <section class="card">
        <h2>Peças vendidas</h2>
        <div id="v-itens"></div>
        <div class="add-comp">
          <button type="button" class="botao sec peq" id="add-item">+ Item</button>
          <select id="add-peca" style="min-width:220px;border:1px solid #cfc4b2;border-radius:8px;padding:8px 10px"><option value="">Peça do estoque...</option>${(estado.pecasVenda || []).map((x) => `<option value="${x.id}">${esc(x.nome + (x.variacao ? ' · ' + x.variacao : ''))} (${numero(x.quantidade, 0)})</option>`).join('')}</select>
          <select id="add-proj" style="min-width:220px;border:1px solid #cfc4b2;border-radius:8px;padding:8px 10px"><option value="">Projeto sob medida...</option>${projetos.map((x) => `<option value="${x.id}">${esc(x.nome)}</option>`).join('')}</select>
          <div style="margin-left:auto;font-size:18px;font-weight:900;color:var(--terracota)" id="v-total"></div>
        </div>
      </section>
      <section class="card">
        <h2>Pagamento</h2><p class="sub">Divida em sinal e saldo, ou receba à vista. Ao marcar como recebido, a taxa da forma de pagamento é descontada.</p>
        <div id="v-recs"></div>
        <div class="add-comp">
          <button type="button" class="botao sec peq" id="gerar-sinal">Sinal + saldo (${numero((estado.perfil || {}).sinal_pct ?? 50)}%)</button>
          <button type="button" class="botao sec peq" id="gerar-vista">À vista</button>
          <button type="button" class="botao texto peq" id="add-rec">+ Parcela</button>
        </div>
      </section>`;

    const caixaItens = document.getElementById('v-itens');
    const caixaRecs = document.getElementById('v-recs');
    const atTotal = () => { document.getElementById('v-total').textContent = (Number(v.desconto) ? `Desconto ${moeda(v.desconto)} · ` : '') + 'Total: ' + moeda(total()); };
    const desenharItens = () => {
      caixaItens.innerHTML = ed.itens.map((it, i) => `<div class="grade g4" style="align-items:end;margin-top:10px" data-i="${i}">
        ${campo(i === 0 ? 'Peça' : '', `<input data-it="descricao" value="${esc(it.descricao)}" placeholder="Ex.: Hang plant médio">`)}
        ${campo(i === 0 ? 'Quantidade' : '', `<input type="number" step="any" data-it="quantidade" value="${it.quantidade ?? 1}">`)}
        ${campo(i === 0 ? 'Valor unitário' : '', `<div class="com-sufixo"><input type="number" step="any" data-it="valor_unitario" value="${it.valor_unitario ?? ''}"><span>R$</span></div>`)}
        <div><button type="button" class="botao texto peq" data-tirar-item>Remover</button></div></div>`).join('') || '<p class="ajuda">Nenhum item.</p>';
      caixaItens.querySelectorAll('[data-i]').forEach((row) => {
        const it = ed.itens[Number(row.dataset.i)];
        row.querySelectorAll('[data-it]').forEach((el) => el.addEventListener('input', () => { it[el.dataset.it] = el.type === 'number' ? valorNum(el.value) : el.value; atTotal(); }));
        row.querySelector('[data-tirar-item]').addEventListener('click', () => { ed.itens.splice(Number(row.dataset.i), 1); desenharItens(); atTotal(); });
      });
    };
    const desenharRecs = () => {
      caixaRecs.innerHTML = ed.recs.length ? `<div class="tabela-rolagem"><table class="lista">
        <thead><tr><th>Parcela</th><th>Vencimento</th><th class="num">Valor</th><th>Situação</th><th></th></tr></thead>
        <tbody>${ed.recs.map((r, i) => r.status === 'recebido'
          ? `<tr><td>${esc(r.descricao || 'Parcela ' + (i + 1))}</td><td>${dataBR(r.vencimento)}</td><td class="num">${moeda(r.valor)}</td>
              <td><span class="selo status-recebido">Recebido ${dataBR(r.recebido_em)}</span><br><span style="font-size:12px;color:var(--texto-2)">${esc(FORMAS[r.forma] || '')}${r.parcelas_cartao ? ' ' + r.parcelas_cartao + 'x' : ''} · líquido ${moeda(r.valor_liquido)}</span></td><td></td></tr>`
          : `<tr data-r="${i}"><td><input data-rc="descricao" value="${esc(r.descricao)}" style="border:1px solid #cfc4b2;border-radius:6px;padding:6px 8px;width:100%"></td>
              <td><input type="date" data-rc="vencimento" value="${esc(r.vencimento || '')}" style="border:1px solid #cfc4b2;border-radius:6px;padding:6px 8px"></td>
              <td class="num"><input type="number" step="any" data-rc="valor" value="${r.valor ?? ''}" style="border:1px solid #cfc4b2;border-radius:6px;padding:6px 8px;width:110px;text-align:right"></td>
              <td><span class="selo status-pendente">A receber</span></td>
              <td style="white-space:nowrap">${r.id ? '<button type="button" class="botao sec peq" data-receber>Recebi</button>' : '<span class="ajuda">salve para receber</span>'}<button type="button" class="botao texto peq" data-tirar-rec>Remover</button></td></tr>`).join('')}</tbody></table></div>
        ${Math.abs(ed.recs.reduce((s, r) => s + Number(r.valor || 0), 0) - total()) > 0.009 ? `<div class="aviso" style="margin-top:8px">As parcelas somam ${moeda(ed.recs.reduce((s, r) => s + Number(r.valor || 0), 0))}, diferente do total da venda.</div>` : ''}`
        : '<p class="ajuda" style="color:var(--texto-2)">Nenhuma parcela ainda.</p>';
      caixaRecs.querySelectorAll('[data-r]').forEach((row) => {
        const r = ed.recs[Number(row.dataset.r)];
        row.querySelectorAll('[data-rc]').forEach((el) => el.addEventListener('input', () => { r[el.dataset.rc] = el.type === 'number' ? valorNum(el.value) : el.value || null; }));
        row.querySelector('[data-tirar-rec]').addEventListener('click', async () => {
          if (r.id) { const x = await sb.from('recebimentos').delete().eq('id', r.id); if (x.error) return erro(x.error); }
          ed.recs.splice(Number(row.dataset.r), 1); desenharRecs();
        });
        const br = row.querySelector('[data-receber]');
        if (br) br.addEventListener('click', async () => { await salvarVenda(true); formReceber(r, () => App.paginas.venda().catch(erro)); });
      });
    };
    desenharItens(); desenharRecs(); atTotal();

    document.getElementById('v-cli').addEventListener('change', (e) => {
      if (e.target.value === '__novo_cli') {
        e.target.value = v.cliente_id || '';
        App.formCliente(null, (novo) => {
          clientes.push(novo); clientes.sort((a, b) => a.nome.localeCompare(b.nome));
          v.cliente_id = novo.id;
          desenharVenda(ed, clientes, projetos);
        });
        return;
      }
      v.cliente_id = e.target.value || null;
    });
    document.getElementById('v-data').addEventListener('input', (e) => { v.data = e.target.value; });
    document.getElementById('v-desc').addEventListener('input', (e) => { v.descricao = e.target.value; });
    document.getElementById('add-item').addEventListener('click', () => { ed.itens.push({ descricao: '', quantidade: 1, valor_unitario: 0 }); desenharItens(); });
    document.getElementById('add-peca').addEventListener('change', (e) => {
      const p = (estado.pecasVenda || []).find((x) => x.id === e.target.value);
      if (!p) return;
      ed.itens = ed.itens.filter((i) => i.descricao || Number(i.valor_unitario));
      ed.itens.push({ peca_id: p.id, descricao: p.nome + (p.variacao ? ' · ' + p.variacao : ''), quantidade: 1, valor_unitario: (Number(p.preco_promocional) > 0 && Number(p.preco_promocional) < Number(p.preco_venda) ? Number(p.preco_promocional) : Number(p.preco_venda)) || 0 });
      e.target.value = ''; desenharItens(); atTotal();
    });
    document.getElementById('add-proj').addEventListener('change', (e) => {
      const p = projetos.find((x) => x.id === e.target.value);
      if (!p) return;
      ed.itens = ed.itens.filter((i) => i.descricao || Number(i.valor_unitario));
      ed.itens.push({ projeto_id: p.id, descricao: p.nome, quantidade: 1, valor_unitario: (p.precificacoes && p.precificacoes[0] && Number(p.precificacoes[0].preco_final)) || 0 });
      e.target.value = ''; desenharItens(); atTotal();
    });
    const pendentesFora = () => ed.recs.filter((r) => r.status === 'recebido');
    document.getElementById('gerar-sinal').addEventListener('click', () => {
      const t = total() - pendentesFora().reduce((s, r) => s + Number(r.valor || 0), 0);
      const sinal = Number((estado.perfil || {}).sinal_pct ?? 50);
      const s1 = r2(t * sinal / 100);
      ed.recs = [...pendentesFora(), { numero: 1, descricao: `Sinal (${numero(sinal)}%)`, vencimento: hojeISO(), valor: s1, status: 'pendente' }, { numero: 2, descricao: 'Saldo na entrega', vencimento: null, valor: r2(t - s1), status: 'pendente' }];
      desenharRecs();
    });
    document.getElementById('gerar-vista').addEventListener('click', () => {
      const t = total() - pendentesFora().reduce((s, r) => s + Number(r.valor || 0), 0);
      ed.recs = [...pendentesFora(), { numero: 1, descricao: 'À vista', vencimento: hojeISO(), valor: r2(t), status: 'pendente' }];
      desenharRecs();
    });
    document.getElementById('add-rec').addEventListener('click', () => { ed.recs.push({ numero: ed.recs.length + 1, descricao: 'Parcela ' + (ed.recs.length + 1), vencimento: null, valor: 0, status: 'pendente' }); desenharRecs(); });

    async function salvarVenda(silencioso) {
      const bt = document.getElementById('bt-salvar-venda');
      bt.disabled = true;
      try {
        const dados = { cliente_id: v.cliente_id || null, data: v.data || hojeISO(), descricao: (v.descricao || '').trim() || null, valor_total: total(), subtotal: r2(total() + Number(v.desconto || 0)) };
        let id = v.id;
        if (id) { const r = await sb.from('vendas').update(dados).eq('id', id); if (r.error) throw r.error; }
        else { const r = await sb.from('vendas').insert(dados).select('id').single(); if (r.error) throw r.error; id = r.data.id; v.id = id; }
        await sb.from('venda_itens').delete().eq('venda_id', id);
        const itens = ed.itens.filter((i) => i.descricao || Number(i.valor_unitario)).map((i) => ({ venda_id: id, projeto_id: i.projeto_id || null, peca_id: i.peca_id || null, descricao: i.descricao || null, quantidade: Number(i.quantidade) || 1, valor_unitario: Number(i.valor_unitario) || 0 }));
        if (itens.length) { const r = await sb.from('venda_itens').insert(itens); if (r.error) throw r.error; }
        // baixa no estoque das peças prontas: refaz os movimentos desta venda
        await sb.from('movimentos_pecas').delete().eq('venda_id', id).eq('tipo', 'venda');
        const movs = itens.filter((i) => i.peca_id).map((i) => ({ peca_id: i.peca_id, tipo: 'venda', quantidade: -Math.abs(Number(i.quantidade) || 1), venda_id: id }));
        if (movs.length && v.status !== 'cancelada') { const r = await sb.from('movimentos_pecas').insert(movs); if (r.error) throw r.error; }
        // parcelas pendentes: regrava todas; recebidas ficam como estão
        await sb.from('recebimentos').delete().eq('venda_id', id).eq('status', 'pendente');
        const pend = ed.recs.filter((r) => r.status !== 'recebido').map((r, i) => ({ venda_id: id, numero: i + 1 + pendentesFora().length, descricao: r.descricao || null, vencimento: r.vencimento || null, valor: Number(r.valor) || 0 }));
        if (pend.length) { const r = await sb.from('recebimentos').insert(pend).select(); if (r.error) throw r.error; ed.recs = [...pendentesFora(), ...r.data]; }
        else ed.recs = pendentesFora();
        await atualizarStatusVenda(id);
        if (!silencioso) toast('Venda salva.');
        if (location.hash !== '#/venda/' + id) history.replaceState(null, '', '#/venda/' + id);
        return true;
      } catch (e) { erro(e); return false; } finally { bt.disabled = false; }
    }
    document.getElementById('bt-salvar-venda').addEventListener('click', async () => { if (!ed.itens.some((i) => i.descricao || Number(i.valor_unitario))) { toast('Adicione pelo menos uma peça.', true); return; } if (await salvarVenda()) App.paginas.venda().catch(erro); });
    const bc = document.getElementById('bt-cancelar');
    if (bc) bc.addEventListener('click', async () => {
      if (!confirm('Cancelar esta venda? Ela deixa de contar nos totais (vendido, recebido e a receber) e as peças voltam para o estoque.')) return;
      await sb.from('vendas').update({ status: 'cancelada' }).eq('id', v.id);
      await sb.from('recebimentos').delete().eq('venda_id', v.id).eq('status', 'pendente');
      await sb.from('movimentos_pecas').delete().eq('venda_id', v.id);
      toast('Venda cancelada. As peças voltaram para o estoque.'); location.hash = '#/vendas';
    });
  }

  /* =================================================================
     Nova venda: itens + desconto + pagamento em uma ou mais formas
     (ex.: parte no dinheiro e parte no crédito, ou sinal agora e saldo depois)
     ================================================================= */
  const FORMAS_PAG = { ...FORMAS, receber: 'Fica a receber' };
  function calcDescontoVenda(base, tipo, v) {
    base = Number(base) || 0; v = Math.max(0, Number(v) || 0);
    const rs = tipo === 'pct' ? base * v / 100 : v;
    return { rs: r2(rs), pct: tipo === 'pct' ? v : (base ? (v / base) * 100 : 0), final: r2(base - rs) };
  }

  function desenharCheckout(ed, clientes, projetos) {
    const v = ed.venda;
    const subtotal = () => r2(ed.itens.reduce((s, i) => s + Number(i.quantidade || 0) * Number(i.valor_unitario || 0), 0));
    const desc = () => calcDescontoVenda(subtotal(), ed.desconto.tipo, ed.desconto.valor);
    const total = () => Math.max(0, desc().final);
    const somaPags = () => r2(ed.pags.reduce((s, p) => s + Number(p.valor || 0), 0));
    const ajustarAuto = () => {
      // a forma marcada como automática fica sempre com o que falta
      const auto = ed.pags.find((p) => p.auto);
      if (!auto) return;
      const outros = ed.pags.filter((p) => p !== auto).reduce((s, p) => s + Number(p.valor || 0), 0);
      auto.valor = Math.max(0, r2(total() - outros));
    };
    const maxP = maxParcelas();

    area().innerHTML = `
      <div class="cabecalho"><div><p style="margin:0 0 4px"><a href="#/vendas">← Vendas</a></p><h1>Nova venda</h1></div>
        <div class="acoes" style="margin:0">${App.carrinho.itens().length ? '<button type="button" class="botao texto" id="bt-esvaziar">Esvaziar carrinho</button>' : ''}
          ${App.carrinho.origem === 'pecas' ? '<a class="botao sec" href="#/pecas">+ Mais peças</a>' : ''}
          <button type="button" class="botao" id="bt-registrar">Registrar venda</button></div></div>
      <section class="card">
        <h2>Peças</h2>
        <div id="ck-itens" class="pecas-grade ck-grade" style="margin-top:12px"></div>
        <div class="add-comp">
          <select id="add-proj" style="min-width:220px;border:1px solid #cfc4b2;border-radius:8px;padding:8px 10px"><option value="">+ Projeto sob medida...</option>${projetos.map((x) => `<option value="${x.id}">${esc(x.nome)}</option>`).join('')}</select>
          <button type="button" class="botao texto peq" id="add-item">+ Item avulso</button>
        </div>
      </section>
      <section class="card">
        <h2>Cliente</h2>
        <div class="grade g3" style="margin-top:12px">
          ${campo('Cliente', `<select id="v-cli"><option value="">Consumidor final</option>${opcoesLista(clientes, v.cliente_id)}<option value="__novo_cli">+ Cadastrar cliente novo...</option></select>`)}
          ${campo('Data da venda', `<input type="date" id="v-data" value="${esc(v.data)}">`)}
          ${campo('Descrição (opcional)', `<input id="v-desc" value="${esc(v.descricao)}" placeholder="Ex.: Feira de domingo">`)}
        </div>
      </section>
      <section class="card">
        <h2>Pagamento</h2>
        <div class="grade g3" style="margin-top:12px">
          ${campo('Desconto em', `<select id="d-tipo">${opcoes({ valor: 'R$ (valor)', pct: '% (porcentagem)' }, ed.desconto.tipo)}</select>`)}
          ${campo('Desconto na compra', `<div class="com-sufixo"><input type="number" step="any" min="0" id="d-valor" value="${ed.desconto.valor || ''}"><span id="d-suf">${ed.desconto.tipo === 'pct' ? '%' : 'R$'}</span></div>`)}
          <div class="calculo" id="d-calc" style="align-self:end"></div>
        </div>
        <p class="sub" style="margin-top:16px">Pode dividir em mais de uma forma: parte no dinheiro e parte no crédito, ou parte agora e o resto a receber.</p>
        <div id="ck-pags"></div>
        <div class="add-comp">
          <button type="button" class="botao sec peq" id="add-pag">+ Outra forma de pagamento</button>
          <button type="button" class="botao texto peq" id="pag-sinal">Sinal + saldo (${numero((estado.perfil || {}).sinal_pct ?? 50)}%)</button>
        </div>
        <div class="resumo-venda" id="ck-resumo"></div>
      </section>`;

    const caixaItens = document.getElementById('ck-itens');
    const caixaPags = document.getElementById('ck-pags');
    const estoqueDe = (it) => { const pc = (estado.pecasVenda || []).find((x) => x.id === it.peca_id); return pc ? Number(pc.quantidade) : null; };

    const resumo = () => {
      ajustarAuto();
      caixaPags.querySelectorAll('[data-pv]').forEach((el) => { const p = ed.pags[Number(el.dataset.pv)]; if (p && p.auto && document.activeElement !== el) el.value = p.valor; });
      caixaPags.querySelectorAll('[data-taxa]').forEach((el) => {
        const p = ed.pags[Number(el.dataset.taxa)];
        if (p.forma === 'receber') { el.innerHTML = 'fica em A receber'; return; }
        const tx = taxaDe(p.forma, p.parcelas);
        el.innerHTML = tx ? `taxa ${numero(tx)}% · recebe ${moeda(Number(p.valor || 0) * (1 - tx / 100))}` : 'sem taxa';
      });
      const cd = desc();
      document.getElementById('d-suf').textContent = ed.desconto.tipo === 'pct' ? '%' : 'R$';
      document.getElementById('d-calc').innerHTML = cd.rs ? (cd.rs > subtotal() ? '<span style="color:var(--perigo)">O desconto é maior que o subtotal.</span>' : `Desconto de <strong>${moeda(cd.rs)}</strong> (${numero(cd.pct, 1)}%)`) : 'Sem desconto.';
      const agora = ed.pags.filter((p) => p.forma !== 'receber').reduce((s, p) => s + Number(p.valor || 0), 0);
      const liq = ed.pags.filter((p) => p.forma !== 'receber').reduce((s, p) => s + Number(p.valor || 0) * (1 - taxaDe(p.forma, p.parcelas) / 100), 0);
      const dif = r2(total() - somaPags());
      document.getElementById('ck-resumo').innerHTML = `
        <div><div class="rot">Subtotal</div><div class="val">${moeda(subtotal())}</div></div>
        ${cd.rs ? `<div><div class="rot">Desconto</div><div class="val">- ${moeda(cd.rs)}</div></div>` : ''}
        <div><div class="rot">Total</div><div class="val">${moeda(total())}</div></div>
        <div><div class="rot">Recebe agora</div><div class="val">${moeda(agora)}</div></div>
        <div><div class="rot">Você recebe (sem taxas)</div><div class="val">${moeda(liq)}</div></div>
        ${Math.abs(dif) > 0.009 ? `<div style="background:#fbe3d6"><div class="rot">${dif > 0 ? 'Falta distribuir' : 'Passou do total'}</div><div class="val" style="color:var(--perigo)">${moeda(Math.abs(dif))}</div></div>` : ''}`;
    };

    const pecaDe = (id) => (estado.pecasVenda || []).find((x) => x.id === id);
    const fotoPeca = (pc) => (pc && ((pc.fotos || [])[0] || {}).url) || '';
    const promoDe = (pc) => pc && Number(pc.preco_promocional) > 0 && Number(pc.preco_promocional) < Number(pc.preco_venda);
    const precoPeca = (pc) => (promoDe(pc) ? Number(pc.preco_promocional) : Number(pc.preco_venda)) || 0;
    const precoHtml = (pc, valor) => {
      if (promoDe(pc) && Number(valor) === Number(pc.preco_promocional))
        return `${moeda(valor)} <s style="font-size:13px;font-weight:400;color:var(--texto-2)">${moeda(pc.preco_venda)}</s> <span class="selo status-pendente">-${numero((1 - pc.preco_promocional / pc.preco_venda) * 100, 0)}%</span>`;
      return moeda(valor);
    };
    const desenharItens = () => {
      caixaItens.innerHTML = ed.itens.map((it, i) => {
        const pc = it.peca_id ? pecaDe(it.peca_id) : null;
        const est = pc ? Number(pc.quantidade) : null;
        const linha = Number(it.quantidade || 0) * Number(it.valor_unitario || 0);
        const passo = `<div class="ck-qtd"><button type="button" data-menos aria-label="Menos uma">−</button><input type="number" min="1" step="1" data-it="quantidade" value="${it.quantidade ?? 1}" aria-label="Quantidade"><button type="button" data-mais aria-label="Mais uma">+</button></div>`;
        if (pc) return `<article class="peca-card" data-i="${i}">
            <div class="peca-foto">${fotoPeca(pc) ? `<img src="${esc(fotoPeca(pc))}" alt="${esc(pc.nome)}">` : '<span>Sem foto</span>'}</div>
            <div class="peca-info">
              <strong>${esc(pc.nome)}</strong><span class="peca-sub">${esc(pc.variacao || ' ')}</span>
              <span class="peca-preco">${precoHtml(pc, it.valor_unitario)}</span>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px">${passo}<strong data-linha>${moeda(linha)}</strong></div>
              ${est !== null && Number(it.quantidade) > est ? `<span style="color:var(--perigo);font-size:13px">Só ${numero(est, 0)} em estoque.</span>` : `<span class="peca-sub">${numero(est, 0)} em estoque</span>`}
            </div>
            <div class="peca-acoes"><button type="button" class="botao texto peq" data-tirar-item>Remover</button></div>
          </article>`;
        return `<article class="peca-card" data-i="${i}">
            <div class="peca-foto"><span>${it.projeto_id ? 'Sob medida' : 'Item avulso'}</span></div>
            <div class="peca-info" style="gap:8px">
              <input data-it="descricao" value="${esc(it.descricao)}" placeholder="O que foi vendido" aria-label="Descrição" class="ck-campo">
              <div class="com-sufixo"><input type="number" step="any" data-it="valor_unitario" value="${it.valor_unitario ?? ''}" aria-label="Valor unitário" class="ck-campo"><span>R$</span></div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">${passo}<strong data-linha>${moeda(linha)}</strong></div>
            </div>
            <div class="peca-acoes"><button type="button" class="botao texto peq" data-tirar-item>Remover</button></div>
          </article>`;
      }).join('') + `<button type="button" class="ck-adicionar" id="ck-add-peca"><span>+</span>Adicionar peça</button>`;
      caixaItens.querySelectorAll('[data-i]').forEach((card) => {
        const it = ed.itens[Number(card.dataset.i)];
        const atLinha = () => { card.querySelector('[data-linha]').textContent = moeda(Number(it.quantidade || 0) * Number(it.valor_unitario || 0)); resumo(); };
        card.querySelectorAll('[data-it]').forEach((el) => el.addEventListener('input', () => { it[el.dataset.it] = el.type === 'number' ? valorNum(el.value) : el.value; atLinha(); }));
        const qtd = card.querySelector('[data-it=quantidade]');
        card.querySelector('[data-menos]').addEventListener('click', () => { it.quantidade = Math.max(1, Number(it.quantidade || 1) - 1); qtd.value = it.quantidade; salvarCarrinho(); desenharItens(); resumo(); });
        card.querySelector('[data-mais]').addEventListener('click', () => { it.quantidade = Number(it.quantidade || 0) + 1; qtd.value = it.quantidade; salvarCarrinho(); desenharItens(); resumo(); });
        card.querySelector('[data-tirar-item]').addEventListener('click', () => { ed.itens.splice(Number(card.dataset.i), 1); salvarCarrinho(); desenharItens(); resumo(); });
      });
      document.getElementById('ck-add-peca').addEventListener('click', escolherPecas);
    };
    // o carrinho acompanha o que está na tela, para não perder nada se sair e voltar
    const salvarCarrinho = () => App.carrinho.salvar(ed.itens.filter((i) => i.peca_id));
    const adicionarPeca = (pc) => {
      const igual = ed.itens.find((i) => i.peca_id === pc.id);
      if (igual) igual.quantidade = Number(igual.quantidade || 0) + 1;
      else ed.itens.push({ peca_id: pc.id, descricao: pc.nome + (pc.variacao ? ' · ' + pc.variacao : ''), quantidade: 1, valor_unitario: precoPeca(pc) });
      salvarCarrinho();
    };
    const escolherPecas = () => {
      const lista = estado.pecasVenda || [];
      const qtdNa = (id) => ed.itens.filter((i) => i.peca_id === id).reduce((s, i) => s + Number(i.quantidade || 0), 0);
      const cards = (filtro) => lista.filter((pc) => !filtro || (pc.nome + ' ' + (pc.variacao || '')).toLowerCase().includes(filtro)).map((pc) => `
        <button type="button" class="peca-card ck-escolha" data-escolher="${pc.id}" ${Number(pc.quantidade) <= 0 ? 'data-sem="1"' : ''}>
          <div class="peca-foto">${fotoPeca(pc) ? `<img src="${esc(fotoPeca(pc))}" alt="">` : '<span>Sem foto</span>'}</div>
          <div class="peca-info"><strong>${esc(pc.nome)}</strong><span class="peca-sub">${esc(pc.variacao || ' ')}</span>
            <span class="peca-preco">${precoHtml(pc, precoPeca(pc))}</span>
            <span class="peca-sub">${numero(pc.quantidade, 0)} em estoque${qtdNa(pc.id) ? ` · <strong style="color:var(--terracota)" data-na>${qtdNa(pc.id)} na venda</strong>` : ''}</span></div>
        </button>`).join('') || '<p class="ajuda">Nenhuma peça encontrada.</p>';
      abrirModal({
        titulo: 'Adicionar peças',
        textoSalvar: 'Pronto',
        corpo: `<div class="campo" style="margin-bottom:12px"><input id="ck-busca" placeholder="Buscar peça" aria-label="Buscar peça"></div>
          <p class="ajuda" style="margin:0 0 10px;color:var(--texto-2);font-size:13px">Clique na peça para somar 1. Pode clicar em várias.</p>
          <div class="pecas-grade ck-escolher" id="ck-lista">${cards('')}</div>`,
        aoAbrir: (form) => {
          form.closest('.fundo-modal').classList.add('modal-largo');
          const ligar = () => form.querySelectorAll('[data-escolher]').forEach((b) => b.addEventListener('click', () => {
            const pc = lista.find((x) => x.id === b.dataset.escolher);
            adicionarPeca(pc);
            b.querySelector('.peca-info').lastElementChild.innerHTML = `${numero(pc.quantidade, 0)} em estoque · <strong style="color:var(--terracota)">${qtdNa(pc.id)} na venda</strong>`;
            b.classList.remove('ck-pulso'); void b.offsetWidth; b.classList.add('ck-pulso');
            desenharItens(); resumo();
          }));
          form.querySelector('#ck-busca').addEventListener('input', (e) => { form.querySelector('#ck-lista').innerHTML = cards(e.target.value.toLowerCase().trim()); ligar(); });
          ligar();
        },
        aoSalvar: async () => {}
      });
    };

    const desenharPags = () => {
      caixaPags.innerHTML = ed.pags.map((p, i) => `<div class="pag-linha" data-p="${i}">
        ${campo(i === 0 ? 'Forma' : '', `<select data-pc="forma">${opcoes(FORMAS_PAG, p.forma)}</select>`)}
        ${p.forma === 'credito' ? campo(i === 0 ? 'Parcelas' : '', `<select data-pc="parcelas">${Array.from({ length: maxP }, (_, k) => `<option value="${k + 1}" ${Number(p.parcelas) === k + 1 ? 'selected' : ''}>${k + 1}x</option>`).join('')}</select>`)
          : p.forma === 'receber' ? campo(i === 0 ? 'Vencimento' : '', `<input type="date" data-pc="vencimento" value="${esc(p.vencimento || '')}">`) : '<div></div>'}
        ${campo(i === 0 ? 'Valor' : '', `<div class="com-sufixo"><input type="number" step="any" min="0" data-pc="valor" data-pv="${i}" value="${p.valor ?? ''}"><span>R$</span></div>`)}
        <div class="ajuda" data-taxa="${i}" style="padding-bottom:10px;font-size:13px;color:var(--texto-2)"></div>
        <div style="padding-bottom:6px">${ed.pags.length > 1 ? '<button type="button" class="botao texto peq" data-tirar-pag>Remover</button>' : ''}</div>
      </div>`).join('');
      caixaPags.querySelectorAll('[data-p]').forEach((row) => {
        const p = ed.pags[Number(row.dataset.p)];
        row.querySelectorAll('[data-pc]').forEach((el) => el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => {
          const k = el.dataset.pc;
          if (k === 'valor') {
            p.valor = valorNum(el.value) || 0;
            // quem digitou o valor deixa de ser automática; a automática passa para outra linha
            if (p.auto) { p.auto = false; const outra = ed.pags.find((x) => x !== p); if (outra) outra.auto = true; }
            resumo(); return;
          }
          p[k] = k === 'parcelas' ? Number(el.value) : el.value || null;
          if (k === 'forma') { if (p.forma === 'receber' && !p.vencimento) p.vencimento = null; desenharPags(); }
          resumo();
        }));
        const t = row.querySelector('[data-tirar-pag]');
        if (t) t.addEventListener('click', () => {
          const eraAuto = p.auto;
          ed.pags.splice(Number(row.dataset.p), 1);
          if (eraAuto || !ed.pags.some((x) => x.auto)) ed.pags[ed.pags.length - 1].auto = true;
          desenharPags(); resumo();
        });
      });
      resumo();
    };
    desenharItens(); desenharPags();

    document.getElementById('d-tipo').addEventListener('change', (e) => { ed.desconto.tipo = e.target.value; resumo(); });
    document.getElementById('d-valor').addEventListener('input', (e) => { ed.desconto.valor = valorNum(e.target.value) || 0; resumo(); });
    document.getElementById('v-cli').addEventListener('change', (e) => {
      if (e.target.value === '__novo_cli') {
        e.target.value = v.cliente_id || '';
        App.formCliente(null, (novo) => {
          clientes.push(novo); clientes.sort((a, b) => a.nome.localeCompare(b.nome));
          v.cliente_id = novo.id;
          const op = document.createElement('option'); op.value = novo.id; op.textContent = novo.nome;
          e.target.insertBefore(op, e.target.lastElementChild); e.target.value = novo.id;
        });
        return;
      }
      v.cliente_id = e.target.value || null;
    });
    document.getElementById('v-data').addEventListener('input', (e) => { v.data = e.target.value; });
    document.getElementById('v-desc').addEventListener('input', (e) => { v.descricao = e.target.value; });
    document.getElementById('add-item').addEventListener('click', () => { ed.itens.push({ descricao: '', quantidade: 1, valor_unitario: 0 }); desenharItens(); resumo(); });
    document.getElementById('add-proj').addEventListener('change', (e) => {
      const p = projetos.find((x) => x.id === e.target.value);
      if (!p) return;
      ed.itens.push({ projeto_id: p.id, descricao: p.nome, quantidade: 1, valor_unitario: (p.precificacoes && p.precificacoes[0] && Number(p.precificacoes[0].preco_final)) || 0 });
      e.target.value = ''; desenharItens(); resumo();
    });
    document.getElementById('add-pag').addEventListener('click', () => {
      ed.pags.forEach((p) => { p.auto = false; });
      ed.pags.push({ forma: ed.pags.some((p) => p.forma === 'dinheiro') ? 'credito' : 'dinheiro', parcelas: 1, valor: 0, vencimento: null, auto: true });
      desenharPags();
    });
    document.getElementById('pag-sinal').addEventListener('click', () => {
      const sinal = Number((estado.perfil || {}).sinal_pct ?? 50);
      ed.pags = [{ forma: 'pix', parcelas: 1, valor: r2(total() * sinal / 100), vencimento: null, auto: false }, { forma: 'receber', parcelas: 1, valor: 0, vencimento: null, auto: true }];
      desenharPags();
    });
    const be = document.getElementById('bt-esvaziar');
    if (be) be.addEventListener('click', () => { if (!confirm('Tirar todas as peças do carrinho?')) return; App.carrinho.limpar(); ed.itens = []; desenharItens(); resumo(); be.remove(); });

    document.getElementById('bt-registrar').addEventListener('click', async (ev) => {
      const bt = ev.currentTarget;
      const itens = ed.itens.filter((i) => i.descricao || Number(i.valor_unitario));
      if (!itens.length) { toast('Adicione pelo menos uma peça.', true); return; }
      const cd = desc();
      if (cd.rs > subtotal()) { toast('O desconto é maior que o subtotal.', true); return; }
      ajustarAuto();
      const pags = ed.pags.filter((p) => Number(p.valor) > 0);
      if (Math.abs(r2(total() - pags.reduce((s, p) => s + Number(p.valor || 0), 0))) > 0.009) { toast(`Os pagamentos somam ${moeda(somaPags())}, mas o total é ${moeda(total())}.`, true); return; }
      const semEstoque = itens.filter((i) => i.peca_id && estoqueDe(i) !== null && Number(i.quantidade) > estoqueDe(i));
      if (semEstoque.length && !confirm(`Sem estoque suficiente: ${semEstoque.map((i) => i.descricao).join(', ')}. Registrar mesmo assim?`)) return;
      bt.disabled = true;
      try {
        const data = v.data || hojeISO();
        const descricao = (v.descricao || '').trim() || (itens.length === 1 ? itens[0].descricao + (Number(itens[0].quantidade) > 1 ? ` (${itens[0].quantidade})` : '') : `${itens[0].descricao} e mais ${itens.length - 1}`);
        const r = await sb.from('vendas').insert({ cliente_id: v.cliente_id || null, data, descricao, valor_total: total(), subtotal: subtotal(), desconto: cd.rs || 0 }).select('id').single();
        if (r.error) throw r.error;
        const id = r.data.id;
        const linhas = itens.map((i) => ({ venda_id: id, projeto_id: i.projeto_id || null, peca_id: i.peca_id || null, descricao: i.descricao || null, quantidade: Number(i.quantidade) || 1, valor_unitario: Number(i.valor_unitario) || 0 }));
        const ri = await sb.from('venda_itens').insert(linhas); if (ri.error) throw ri.error;
        const recs = pags.map((p, k) => {
          const valor = r2(p.valor);
          if (p.forma === 'receber') return { venda_id: id, numero: k + 1, descricao: 'A receber', vencimento: p.vencimento || null, valor };
          const n = p.forma === 'credito' ? Number(p.parcelas) || 1 : null, tx = taxaDe(p.forma, n);
          return { venda_id: id, numero: k + 1, descricao: FORMAS[p.forma] + (n ? ` ${n}x` : ''), vencimento: data, valor, status: 'recebido', recebido_em: data, forma: p.forma, parcelas_cartao: n, taxa_pct: tx, valor_liquido: r2(valor - valor * tx / 100) };
        });
        if (recs.length) { const rr = await sb.from('recebimentos').insert(recs); if (rr.error) throw rr.error; }
        const movs = linhas.filter((i) => i.peca_id).map((i) => ({ peca_id: i.peca_id, tipo: 'venda', quantidade: -Math.abs(i.quantidade), venda_id: id }));
        if (movs.length) { const rm = await sb.from('movimentos_pecas').insert(movs); if (rm.error) throw rm.error; }
        await sb.from('vendas').update({ status: recs.length && recs.every((x) => x.status === 'recebido') ? 'quitada' : 'aberta' }).eq('id', id);
        App.carrinho.limpar();
        const origem = App.carrinho.origem; App.carrinho.origem = null;
        toast('Venda registrada.' + (movs.length ? ' Estoque atualizado.' : ''));
        location.hash = origem === 'pecas' ? '#/pecas' : '#/venda/' + id;
      } catch (e) { erro(e); } finally { bt.disabled = false; }
    });
  }

  /* =================================================================
     Financeiro (painel do mês)
     ================================================================= */
  const mesISO = (d) => d.toISOString().slice(0, 7);
  const primeiroDia = (ym) => ym + '-01';
  const ultimoDia = (ym) => { const [a, m] = ym.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10); };

  async function gerarFixas(ym) {
    const { data: fixas } = await sb.from('despesas_fixas').select('*').eq('ativo', true);
    if (!fixas || !fixas.length) return;
    const { data: ja } = await sb.from('despesas').select('despesa_fixa_id').eq('mes_ref', primeiroDia(ym)).not('despesa_fixa_id', 'is', null);
    const tem = new Set((ja || []).map((x) => x.despesa_fixa_id));
    const [a, m] = ym.split('-').map(Number);
    const fim = new Date(Date.UTC(a, m, 0)).getUTCDate();
    const novas = fixas.filter((f) => !tem.has(f.id) && f.criado_em.slice(0, 7) <= ym).map((f) => ({
      descricao: f.descricao, categoria_id: f.categoria_id, valor: f.valor, despesa_fixa_id: f.id, mes_ref: primeiroDia(ym),
      vencimento: `${ym}-${String(Math.min(f.dia_vencimento, fim)).padStart(2, '0')}`
    }));
    if (novas.length) await sb.from('despesas').upsert(novas, { onConflict: 'despesa_fixa_id,mes_ref', ignoreDuplicates: true });
  }

  App.paginas.financeiro = async function () {
    const ym = estado.mesFinanceiro || mesISO(new Date());
    estado.mesFinanceiro = ym;
    await gerarFixas(ym);
    const ini = primeiroDia(ym), fim = ultimoDia(ym), ano = ym.slice(0, 4);
    const [vendasAno, recsMes, pend, despMes, despPend, cats] = await Promise.all([
      sb.from('vendas').select('data, valor_total, status').gte('data', ano + '-01-01').lte('data', ano + '-12-31').neq('status', 'cancelada'),
      sb.from('recebimentos').select('*, vendas(descricao, status, clientes(nome))').eq('status', 'recebido').gte('recebido_em', ini).lte('recebido_em', fim),
      sb.from('recebimentos').select('*, vendas(descricao, status, clientes(nome))').eq('status', 'pendente').order('vencimento', { nullsFirst: false }),
      sb.from('despesas').select('*').gte('vencimento', ini).lte('vencimento', fim).order('vencimento'),
      sb.from('despesas').select('*').eq('status', 'pendente').lt('vencimento', ini),
      sb.from('categorias_financeiras').select('*').eq('ativo', true).order('ordem')
    ]);
    const categorias = cats.data || [];
    const catDe = (id) => categorias.find((c) => c.id === id) || {};
    const fatMes = (vendasAno.data || []).filter((v) => v.data >= ini && v.data <= fim).reduce((s, v) => s + Number(v.valor_total || 0), 0);
    const fatAno = (vendasAno.data || []).reduce((s, v) => s + Number(v.valor_total || 0), 0);
    recsMes.data = (recsMes.data || []).filter((r) => !r.vendas || r.vendas.status !== 'cancelada');
    const recebido = (recsMes.data || []).reduce((s, r) => s + Number(r.valor_liquido ?? r.valor ?? 0), 0);
    const taxas = (recsMes.data || []).reduce((s, r) => s + Number(r.valor || 0) - Number(r.valor_liquido ?? r.valor ?? 0), 0);
    const aReceber = (pend.data || []).filter((r) => !r.vendas || r.vendas.status !== 'cancelada');
    const despesas = despMes.data || [];
    const pagas = despesas.filter((d) => d.status === 'pago');
    const pagasDespesa = pagas.filter((d) => catDe(d.categoria_id).tipo !== 'retirada').reduce((s, d) => s + Number(d.valor || 0), 0);
    const prolabore = pagas.filter((d) => catDe(d.categoria_id).tipo === 'retirada').reduce((s, d) => s + Number(d.valor || 0), 0);
    const resultado = recebido - pagasDespesa;
    const porCat = {};
    pagas.filter((d) => catDe(d.categoria_id).tipo !== 'retirada').forEach((d) => { const n = catDe(d.categoria_id).nome || 'Sem categoria'; porCat[n] = (porCat[n] || 0) + Number(d.valor || 0); });
    const maxCat = Math.max(1, ...Object.values(porCat));
    const hoje = hojeISO();
    const nomeMes = (() => { const t = new Date(ini + 'T12:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }); return t.charAt(0).toUpperCase() + t.slice(1); })();
    const atrasadas = despPend.data || [];

    area().innerHTML = `
      <div class="cabecalho">
        <div><h1>Financeiro</h1><p>Visão de caixa: conta quando o dinheiro entra ou sai de verdade.</p></div>
        <div class="acoes" style="margin:0;align-items:center">
          <button type="button" class="botao texto" id="mes-ant" aria-label="Mês anterior">←</button>
          <strong style="min-width:150px;text-align:center">${esc(nomeMes)}</strong>
          <button type="button" class="botao texto" id="mes-prox" aria-label="Próximo mês">→</button>
        </div>
      </div>
      <div class="indicadores" style="margin-top:0">
        <div class="indicador"><div class="rot">Recebido (líquido)${App.dica('O que entrou de fato no mês, já sem as taxas da maquininha.')}</div><div class="val" style="font-size:22px">${moeda(recebido)}</div>${taxas ? `<div style="font-size:12px;color:var(--texto-2)">taxas: ${moeda(taxas)}</div>` : ''}</div>
        <div class="indicador"><div class="rot">Despesas pagas</div><div class="val" style="font-size:22px">${moeda(pagasDespesa)}</div></div>
        <div class="indicador"><div class="rot">Resultado do ateliê${App.dica('Recebido menos despesas pagas no mês. É o que o ateliê gerou, antes do seu pró-labore.')}</div><div class="val" style="font-size:22px;color:${resultado < 0 ? 'var(--perigo)' : 'var(--ok)'}">${moeda(resultado)}</div></div>
        <div class="indicador"><div class="rot">Pró-labore retirado</div><div class="val" style="font-size:22px">${moeda(prolabore)}</div><div style="font-size:12px;color:var(--texto-2)">sobra: ${moeda(resultado - prolabore)}</div></div>
      </div>
      <div class="indicadores">
        <div class="indicador"><div class="rot">Vendido no mês${App.dica('Soma das vendas feitas no mês, recebidas ou não.')}</div><div class="val" style="font-size:20px">${moeda(fatMes)}</div></div>
        <div class="indicador"><div class="rot">A receber</div><div class="val" style="font-size:20px">${moeda(aReceber.reduce((s, r) => s + Number(r.valor || 0), 0))}</div></div>
        <div class="indicador"><div class="rot">Vendido em ${ano}${App.dica('Acompanhe junto com o teto de faturamento do MEI.')}</div><div class="val" style="font-size:20px">${moeda(fatAno)}</div></div>
      </div>

      <div class="grade g2" style="margin-top:20px;align-items:start">
        <section class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><h2>Despesas do mês</h2>
            <div class="acoes" style="margin:0"><a class="botao texto peq" href="#/nota/nova">Nota de compra</a><button type="button" class="botao texto peq" id="bt-fixas">Despesas fixas</button><button type="button" class="botao sec peq" id="bt-prolabore">+ Pró-labore</button><button type="button" class="botao peq" id="bt-despesa">+ Despesa</button></div></div>
          ${atrasadas.length ? `<div class="aviso" style="margin-top:10px">${atrasadas.length} despesa(s) de meses anteriores ainda não paga(s): ${moeda(atrasadas.reduce((s, d) => s + Number(d.valor || 0), 0))}.</div>` : ''}
          ${despesas.length ? `<div class="linhas" style="margin-top:12px">${despesas.map((d) => `<div style="align-items:center;padding:6px 0;border-bottom:1px solid var(--linha)">
            <span>${esc(d.descricao)}${d.despesa_fixa_id ? ' <span class="selo" style="font-size:11px">fixa</span>' : d.parcelas_total ? ' <span class="selo" style="font-size:11px">parcelada</span>' : ''}<br><span style="font-size:12px;color:var(--texto-2);font-weight:400">${esc(catDe(d.categoria_id).nome || '')} · ${d.status === 'pago' ? 'pago em ' + dataBR(d.pago_em) : `<span class="${d.vencimento < hoje ? 'atrasado' : ''}">vence ${dataBR(d.vencimento)}</span>`}</span></span>
            <span style="display:flex;gap:6px;align-items:center">${moeda(d.valor)}${d.status === 'pendente' ? `<button type="button" class="botao sec peq" data-pagar="${d.id}">Paguei</button>` : ''}<button type="button" class="botao texto peq" data-editar-desp="${d.id}">Editar</button></span></div>`).join('')}</div>` : '<p class="ajuda" style="color:var(--texto-2);margin-top:12px">Nenhuma despesa neste mês.</p>'}
          ${Object.keys(porCat).length ? `<h3 style="margin:18px 0 8px">Para onde foi o dinheiro</h3>${Object.entries(porCat).sort((a, b) => b[1] - a[1]).map(([n, v]) => `<div style="display:grid;grid-template-columns:130px 1fr 90px;gap:8px;align-items:center;font-size:13px;margin-bottom:6px"><span>${esc(n)}</span><span style="background:var(--creme-2);border-radius:4px;height:12px"><span style="display:block;height:12px;border-radius:4px;background:var(--terracota);width:${(v / maxCat) * 100}%"></span></span><span style="text-align:right;font-weight:700">${moeda(v)}</span></div>`).join('')}` : ''}
        </section>
        <section class="card">
          <h2>A receber</h2>
          ${aReceber.length ? `<div class="linhas" style="margin-top:12px">${aReceber.map((r) => `<div style="align-items:center;padding:6px 0;border-bottom:1px solid var(--linha)">
            <span><a href="#/venda/${r.venda_id}">${esc((r.vendas && r.vendas.clientes && r.vendas.clientes.nome) || (r.vendas && r.vendas.descricao) || 'Venda')}</a><br><span style="font-size:12px;color:var(--texto-2);font-weight:400">${esc(r.descricao || '')} · ${r.vencimento ? `<span class="${r.vencimento < hoje ? 'atrasado' : ''}">vence ${dataBR(r.vencimento)}</span>` : 'sem data'}</span></span>
            <span style="display:flex;gap:6px;align-items:center">${moeda(r.valor)}<button type="button" class="botao sec peq" data-receber="${r.id}">Recebi</button></span></div>`).join('')}</div>` : '<p class="ajuda" style="color:var(--texto-2);margin-top:12px">Nada a receber.</p>'}
          <h2 style="margin-top:22px">Recebido no mês</h2>
          ${(recsMes.data || []).length ? `<div class="linhas" style="margin-top:12px">${recsMes.data.map((r) => `<div style="padding:6px 0;border-bottom:1px solid var(--linha)"><span>${esc((r.vendas && r.vendas.clientes && r.vendas.clientes.nome) || (r.vendas && r.vendas.descricao) || 'Venda')}<br><span style="font-size:12px;color:var(--texto-2);font-weight:400">${dataBR(r.recebido_em)} · ${esc(FORMAS[r.forma] || '')}${r.parcelas_cartao ? ' ' + r.parcelas_cartao + 'x' : ''}${Number(r.taxa_pct) ? ` · taxa ${numero(r.taxa_pct)}%` : ''}</span></span><span>${moeda(r.valor_liquido ?? r.valor)}</span></div>`).join('')}</div>` : '<p class="ajuda" style="color:var(--texto-2);margin-top:12px">Nada recebido neste mês.</p>'}
        </section>
      </div>`;

    const mudarMes = (delta) => { const [a, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(a, m - 1 + delta, 1)); estado.mesFinanceiro = d.toISOString().slice(0, 7); App.paginas.financeiro().catch(erro); };
    document.getElementById('mes-ant').addEventListener('click', () => mudarMes(-1));
    document.getElementById('mes-prox').addEventListener('click', () => mudarMes(1));
    const recarregar = () => App.paginas.financeiro().catch(erro);
    document.getElementById('bt-despesa').addEventListener('click', () => formDespesa(null, categorias.filter((c) => c.tipo === 'despesa'), recarregar));
    document.getElementById('bt-prolabore').addEventListener('click', () => formDespesa({ descricao: 'Pró-labore', categoria_id: (categorias.find((c) => c.tipo === 'retirada') || {}).id, status: 'pago', vencimento: hoje, pago_em: hoje }, categorias.filter((c) => c.tipo === 'retirada'), recarregar, true));
    document.getElementById('bt-fixas').addEventListener('click', () => gerenciarFixas(categorias.filter((c) => c.tipo === 'despesa'), recarregar));
    area().querySelectorAll('[data-pagar]').forEach((b) => b.addEventListener('click', async () => {
      const r = await sb.from('despesas').update({ status: 'pago', pago_em: hojeISO() }).eq('id', b.dataset.pagar);
      if (r.error) return erro(r.error);
      toast('Despesa paga.'); recarregar();
    }));
    area().querySelectorAll('[data-editar-desp]').forEach((b) => b.addEventListener('click', () => {
      const d = despesas.find((x) => x.id === b.dataset.editarDesp);
      const ret = catDe(d.categoria_id).tipo === 'retirada';
      formDespesa(d, categorias.filter((c) => c.tipo === (ret ? 'retirada' : 'despesa')), recarregar, ret);
    }));
    area().querySelectorAll('[data-receber]').forEach((b) => b.addEventListener('click', () => formReceber(aReceber.find((r) => r.id === b.dataset.receber), recarregar)));
  };

  async function formDespesa(d, categorias, aoSalvar, retirada) {
    d = d || { vencimento: hojeISO(), status: 'pendente' };
    const { data: materiais } = await sb.from('materiais').select('id, descricao, marca, cor, espessura_mm, unidade_consumo, tipo_material_id').eq('ativo', true);
    const catMaterial = categorias.find((c) => /material/i.test(c.nome));
    abrirModal({
      titulo: retirada ? 'Pró-labore' : d.id ? 'Editar despesa' : 'Nova despesa',
      corpo: `
        ${retirada ? '<p class="ajuda" style="margin:0 0 12px;color:var(--texto-2)">Dinheiro que você tira do ateliê para você. Fica separado das despesas.</p>' : ''}
        <div class="grade g2">
          ${campo('Descrição', `<input name="descricao" value="${esc(d.descricao)}" required>`)}
          ${retirada ? `<input type="hidden" name="categoria_id" value="${esc(d.categoria_id || '')}">` : campo('Categoria', `<select name="categoria_id" data-add-tabela="categorias_financeiras" data-add-tipo="despesa"><option value="">Escolha...</option>${opcoesLista(categorias, d.categoria_id)}${App.opcaoAdicionar()}</select>`)}
          ${campo('Valor', `<div class="com-sufixo"><input type="number" step="any" name="valor" value="${d.valor ?? ''}"><span>R$</span></div>`)}
          ${campo(retirada ? 'Data' : 'Vencimento', `<input type="date" name="vencimento" value="${esc(d.vencimento || hojeISO())}">`)}
        </div>
        ${!retirada && !d.id ? `<div style="margin-top:14px">
          <div class="campo"><label>Como é essa despesa?</label>
            <div class="opcoes-linha" role="radiogroup">
              <label><input type="radio" name="recorrencia" value="pontual" checked> Pontual <span>(uma vez)</span></label>
              <label><input type="radio" name="recorrencia" value="fixa"> Fixa <span>(todo mês)</span></label>
              <label><input type="radio" name="recorrencia" value="parcelada"> Parcelada</label>
            </div>
          </div>
          <div id="bloco-parcelas" class="grade g2" style="margin-top:10px;display:none">
            ${campo('Em quantas vezes', '<div class="com-sufixo"><input type="number" name="parcelas" min="2" max="48" step="1" value="2"><span>x</span></div>')}
            ${campo('O valor informado é', `<select name="valor_e">${opcoes({ total: 'O total da compra', parcela: 'O valor de cada parcela' }, 'total')}</select>`)}
          </div>
          <div class="calculo" id="calc-recorrencia" style="margin-top:10px;display:none"></div>
        </div>` : ''}
        ${!retirada && d.id && (d.despesa_fixa_id || d.parcelas_total) ? `<p class="ajuda" style="margin:12px 0 0;color:var(--texto-2)">${d.despesa_fixa_id ? 'Despesa fixa: esta é a conta de um mês. Para mudar ou parar as próximas, use "Despesas fixas".' : `Parcela ${d.parcela_num} de ${d.parcelas_total}. As outras parcelas não mudam.`}</p>` : ''}
        ${retirada ? '<input type="hidden" name="pago" value="on">' : `<label style="display:flex;gap:8px;align-items:center;margin-top:14px"><input type="checkbox" name="pago" ${d.status === 'pago' ? 'checked' : ''}> <span id="txt-pago">Já paguei</span></label>`}
        ${!retirada && !d.id ? `<div id="bloco-material" style="margin-top:14px;display:none"><div class="grade g2">
          ${campo('Material comprado', `<select name="material_id"><option value="">Não somar no estoque</option>${opcoesLista(materiais || [], null, App.nomeMaterial)}</select>`, '', 'Escolha o material para somar a quantidade comprada no estoque.')}
          ${campo('Quantidade comprada', `<input type="number" step="any" name="quantidade_material" placeholder="metros, gramas ou unidades">`)}
        </div></div>` : ''}`,
      aoAbrir: (form) => {
        const rec = form.querySelectorAll('[name=recorrencia]');
        if (rec.length) {
          const ver = () => {
            const tipo = form.querySelector('[name=recorrencia]:checked').value;
            document.getElementById('bloco-parcelas').style.display = tipo === 'parcelada' ? '' : 'none';
            const calc = document.getElementById('calc-recorrencia');
            const v = valorNum(form.valor.value) || 0;
            const dia = Number((form.vencimento.value || hojeISO()).slice(8, 10));
            document.getElementById('txt-pago').textContent = tipo === 'pontual' ? 'Já paguei' : tipo === 'fixa' ? 'Já paguei a deste mês' : 'Já paguei a 1ª parcela';
            if (tipo === 'fixa') { calc.style.display = ''; calc.innerHTML = `Entra todo mês no dia <strong>${dia}</strong>, com <strong>${moeda(v)}</strong>. Para mudar ou parar depois, use <em>Despesas fixas</em>.`; }
            else if (tipo === 'parcelada') {
              const n = Math.min(48, Math.max(2, Math.round(valorNum(form.parcelas.value) || 2)));
              const parc = form.valor_e.value === 'total' ? v / n : v, total = form.valor_e.value === 'total' ? v : v * n;
              calc.style.display = ''; calc.innerHTML = `<strong>${n}x de ${moeda(r2(parc))}</strong> · total ${moeda(r2(total))}. Uma parcela por mês, a partir do vencimento.`;
            } else calc.style.display = 'none';
          };
          form.addEventListener('input', ver); form.addEventListener('change', ver); ver();
        }
        const bloco = document.getElementById('bloco-material');
        if (bloco && form.categoria_id) {
          const ver = () => { bloco.style.display = catMaterial && form.categoria_id.value === catMaterial.id ? 'block' : 'none'; };
          form.categoria_id.addEventListener('change', ver); ver();
        }
      },
      aoSalvar: async (f) => {
        const pago = f.get('pago') === 'on';
        const dados = { descricao: (f.get('descricao') || '').trim(), categoria_id: f.get('categoria_id') || null, valor: valorNum(f.get('valor')) || 0, vencimento: f.get('vencimento') || hojeISO(), status: pago ? 'pago' : 'pendente', pago_em: pago ? d.pago_em || f.get('vencimento') || hojeISO() : null };
        if (!dados.descricao || !dados.valor) throw new Error('Informe a descrição e o valor.');
        const matId = f.get('material_id'), qtd = valorNum(f.get('quantidade_material'));
        if (matId && qtd) { dados.material_id = matId; dados.quantidade_material = qtd; }
        const tipo = !d.id && !retirada ? (f.get('recorrencia') || 'pontual') : 'pontual';
        let r;
        if (d.id) r = await sb.from('despesas').update(dados).eq('id', d.id);
        else if (tipo === 'fixa') {
          const dia = Number(dados.vencimento.slice(8, 10)) || 10;
          const fx = await sb.from('despesas_fixas').insert({ descricao: dados.descricao, categoria_id: dados.categoria_id, valor: dados.valor, dia_vencimento: dia }).select('id').single();
          if (fx.error) throw fx.error;
          r = await sb.from('despesas').insert({ ...dados, despesa_fixa_id: fx.data.id, mes_ref: dados.vencimento.slice(0, 8) + '01' });
        } else if (tipo === 'parcelada') {
          const n = Math.min(48, Math.max(2, Math.round(valorNum(f.get('parcelas')) || 2)));
          const total = f.get('valor_e') === 'parcela' ? r2(dados.valor * n) : dados.valor;
          const base = Math.floor((total / n) * 100) / 100;
          const grupo = (crypto.randomUUID && crypto.randomUUID()) || null;
          const [a, m, dd] = dados.vencimento.split('-').map(Number);
          const linhas = Array.from({ length: n }, (_, k) => {
            const ult = new Date(a, m - 1 + k + 1, 0).getDate();
            const venc = new Date(a, m - 1 + k, Math.min(dd, ult));
            const iso = `${venc.getFullYear()}-${String(venc.getMonth() + 1).padStart(2, '0')}-${String(venc.getDate()).padStart(2, '0')}`;
            const valor = k === n - 1 ? r2(total - base * (n - 1)) : base;
            const primeira = k === 0;
            return { ...dados, descricao: `${dados.descricao} (${k + 1}/${n})`, valor, vencimento: iso, status: primeira ? dados.status : 'pendente', pago_em: primeira ? dados.pago_em : null,
              parcela_num: k + 1, parcelas_total: n, grupo_parcelas: grupo, material_id: primeira ? dados.material_id : null, quantidade_material: primeira ? dados.quantidade_material : null };
          });
          r = await sb.from('despesas').insert(linhas);
        } else r = await sb.from('despesas').insert(dados);
        if (r.error) throw r.error;
        if (!d.id && matId && qtd) {
          const { data: m } = await sb.from('materiais').select('estoque_atual').eq('id', matId).single();
          await sb.from('materiais').update({ estoque_atual: Number((m && m.estoque_atual) || 0) + qtd }).eq('id', matId);
        }
        toast(retirada ? 'Pró-labore registrado.' : 'Despesa salva.');
        aoSalvar && aoSalvar();
      }
    });
  }

  async function gerenciarFixas(categorias, aoFechar) {
    const { data } = await sb.from('despesas_fixas').select('*').order('descricao');
    const fixas = data || [];
    abrirModal({
      titulo: 'Despesas fixas',
      textoSalvar: 'Adicionar',
      corpo: `
        <p class="ajuda" style="margin:0 0 12px;color:var(--texto-2)">Contas que se repetem todo mês, de qualquer categoria: energia, internet, aluguel, marketing, DAS do MEI. Elas entram sozinhas no financeiro de cada mês.</p>
        ${fixas.length ? `<div class="linhas" style="margin-bottom:16px">${fixas.map((f) => `<div style="align-items:center;padding:6px 0;border-bottom:1px solid var(--linha);${f.ativo ? '' : 'opacity:.5'}"><span>${esc(f.descricao)}<br><span style="font-size:12px;color:var(--texto-2);font-weight:400">dia ${f.dia_vencimento} · ${esc((categorias.find((c) => c.id === f.categoria_id) || {}).nome || '')}</span></span><span style="display:flex;gap:6px;align-items:center">${moeda(f.valor)}<button type="button" class="botao texto peq" data-alt-fixa="${f.id}" data-ativo="${f.ativo}">${f.ativo ? 'Parar' : 'Retomar'}</button></span></div>`).join('')}
          <div class="total"><span>Total por mês</span><span>${moeda(fixas.filter((f) => f.ativo).reduce((s, f) => s + Number(f.valor || 0), 0))}</span></div></div>` : ''}
        <h3 style="margin:0 0 8px">Nova despesa fixa</h3>
        <div class="grade g2">
          ${campo('Descrição', '<input name="descricao" placeholder="Ex.: Internet">')}
          ${campo('Categoria', `<select name="categoria_id">${opcoesLista(categorias, (categorias.find((c) => /fixo/i.test(c.nome)) || {}).id)}</select>`)}
          ${campo('Valor por mês', '<div class="com-sufixo"><input type="number" step="any" name="valor"><span>R$</span></div>')}
          ${campo('Dia do vencimento', '<input type="number" name="dia_vencimento" min="1" max="31" value="10">')}
        </div>`,
      aoAbrir: (form) => {
        form.querySelectorAll('[data-alt-fixa]').forEach((b) => b.addEventListener('click', async () => {
          await sb.from('despesas_fixas').update({ ativo: b.dataset.ativo !== 'true' }).eq('id', b.dataset.altFixa);
          form.closest('.fundo-modal').remove(); gerenciarFixas(categorias, aoFechar);
        }));
      },
      aoSalvar: async (f) => {
        const dados = { descricao: (f.get('descricao') || '').trim(), categoria_id: f.get('categoria_id') || null, valor: valorNum(f.get('valor')) || 0, dia_vencimento: Math.min(31, Math.max(1, Number(f.get('dia_vencimento')) || 10)) };
        if (!dados.descricao || !dados.valor) throw new Error('Informe a descrição e o valor.');
        const r = await sb.from('despesas_fixas').insert(dados);
        if (r.error) throw r.error;
        toast('Despesa fixa adicionada.');
        aoFechar && aoFechar();
      }
    });
  }
})();
