/* =====================================================================
   Documentos da empresa: contratos, notas fiscais, manual de marca,
   logos, cartão de visita... tudo num lugar só, fácil de achar.
   Arquivos ficam no bucket privado "documentos" (cada artesã só vê os seus).
   ===================================================================== */
(function () {
  'use strict';
  const App = window.App;
  const { sb, estado, esc, toast, erro, abrirModal, campo, opcoes, area } = App;

  const CATEGORIAS = {
    contrato: 'Contratos',
    nota_fiscal: 'Notas fiscais',
    marca: 'Manual e identidade visual',
    logo: 'Logos',
    cartao: 'Cartão de visita',
    foto: 'Fotos',
    outro: 'Outros'
  };
  const LIMITE = 50 * 1024 * 1024;
  const ehImagem = (d) => /^image\//.test(d.tipo || '') && !/hei[cf]/i.test(d.tipo || '');
  const extensao = (nome) => ((String(nome || '').match(/\.([a-z0-9]{1,5})$/i) || [])[1] || 'arq').toUpperCase();
  const tamanho = (b) => (b >= 1048576 ? (b / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  const limpar = (n) => String(n || 'arquivo').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').slice(-80);
  const semExt = (n) => String(n || '').replace(/\.[^.]+$/, '');

  let filtro = { cat: '', busca: '' };

  App.paginas.documentos = async function () {
    const { data, error } = await sb.from('documentos').select('*').order('criado_em', { ascending: false });
    if (error) throw error;
    const docs = data || [];
    const imgs = docs.filter(ehImagem).map((d) => d.arquivo_path);
    const assinadas = imgs.length ? ((await sb.storage.from('documentos').createSignedUrls(imgs, 3600)).data || []) : [];
    const miniatura = (d) => (assinadas.find((a) => a.path === d.arquivo_path) || {}).signedUrl || '';
    const contagem = {}; docs.forEach((d) => { contagem[d.categoria] = (contagem[d.categoria] || 0) + 1; });

    area().innerHTML = `
      <div class="cabecalho">
        <div><h1>Documentos</h1><p>Contratos, notas fiscais, manual de marca, logos, cartão de visita: tudo da empresa num lugar só.</p></div>
        <button class="botao" id="enviar-doc">+ Enviar documentos</button>
      </div>
      <div class="filtros-doc">
        <button type="button" class="chip ${!filtro.cat ? 'ativo' : ''}" data-cat="">Todos <span>${docs.length}</span></button>
        ${Object.entries(CATEGORIAS).map(([k, v]) => `<button type="button" class="chip ${filtro.cat === k ? 'ativo' : ''}" data-cat="${k}">${esc(v)} <span>${contagem[k] || 0}</span></button>`).join('')}
      </div>
      <div class="campo" style="margin:12px 0 16px"><input id="busca-doc" placeholder="Buscar pelo nome ou observação" value="${esc(filtro.busca)}" aria-label="Buscar documento"></div>
      <div class="docs-grade" id="lista-doc"></div>`;

    const desenhar = () => {
      const t = filtro.busca.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
      const lista = docs.filter((d) => (!filtro.cat || d.categoria === filtro.cat)
        && (!t || (d.nome + ' ' + (d.observacao || '')).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes(t)));
      document.getElementById('lista-doc').innerHTML = lista.length ? lista.map((d) => `
        <div class="doc-card">
          <button type="button" class="doc-previa" data-abrir="${d.id}" aria-label="Abrir ${esc(d.nome)}">
            ${ehImagem(d) && miniatura(d) ? `<img src="${esc(miniatura(d))}" alt="">` : `<span class="doc-ext">${esc(extensao(d.arquivo_nome))}</span>`}
          </button>
          <div class="doc-info">
            <strong title="${esc(d.nome)}">${esc(d.nome)}</strong>
            <span>${esc(CATEGORIAS[d.categoria] || 'Outros')} · ${tamanho(d.tamanho || 0)} · ${new Date(d.criado_em).toLocaleDateString('pt-BR')}</span>
            ${d.observacao ? `<span class="doc-obs">${esc(d.observacao)}</span>` : ''}
          </div>
          <div class="acoes" style="justify-content:flex-start;gap:4px;margin-top:auto">
            <button type="button" class="botao sec peq" data-abrir="${d.id}">Abrir</button>
            <button type="button" class="botao texto peq" data-baixar="${d.id}">Baixar</button>
            <button type="button" class="botao texto peq" data-editar="${d.id}">Editar</button>
          </div>
        </div>`).join('')
        : `<div class="vazio" style="grid-column:1/-1">${docs.length ? 'Nenhum documento com esse filtro.' : 'Nenhum documento ainda. Envie o manual de marca, os logos, o cartão de visita e os contratos para ter tudo à mão.'}</div>`;
      const achar = (id) => docs.find((d) => d.id === id);
      document.querySelectorAll('[data-abrir]').forEach((b) => b.addEventListener('click', () => abrir(achar(b.dataset.abrir), false)));
      document.querySelectorAll('[data-baixar]').forEach((b) => b.addEventListener('click', () => abrir(achar(b.dataset.baixar), true)));
      document.querySelectorAll('[data-editar]').forEach((b) => b.addEventListener('click', () => editar(achar(b.dataset.editar))));
    };
    desenhar();

    area().querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => { filtro.cat = b.dataset.cat; App.paginas.documentos().catch(erro); }));
    document.getElementById('busca-doc').addEventListener('input', (ev) => { filtro.busca = ev.target.value; desenhar(); });
    document.getElementById('enviar-doc').addEventListener('click', enviar);
  };

  async function abrir(d, baixar) {
    if (!d) return;
    // Abre a aba antes de buscar o link, para o navegador não bloquear
    const aba = baixar ? null : window.open('', '_blank');
    const { data, error } = await sb.storage.from('documentos').createSignedUrl(d.arquivo_path, 600, baixar ? { download: d.arquivo_nome || true } : undefined);
    if (error) { if (aba) aba.close(); return erro(error); }
    if (aba) aba.location.href = data.signedUrl;
    else { const a = document.createElement('a'); a.href = data.signedUrl; a.download = d.arquivo_nome || ''; document.body.appendChild(a); a.click(); a.remove(); }
  }

  function enviar() {
    abrirModal({
      titulo: 'Enviar documentos',
      corpo: `
        <div class="grade g2">
          ${campo('Tipo', `<select name="categoria">${opcoes(CATEGORIAS, filtro.cat || 'outro')}</select>`)}
          ${campo('Nome', '<input name="nome" placeholder="Vazio: usa o nome do arquivo">', '', 'Se enviar vários arquivos, cada um fica com o próprio nome.')}
        </div>
        <div style="margin-top:12px">${campo('Observação (opcional)', '<input name="observacao" placeholder="Ex.: versão 2025, enviado pela agência">')}</div>
        <div style="margin-top:14px">
          <input type="file" id="doc-arqs" name="arquivos" multiple class="sr-only">
          <label for="doc-arqs" class="botao sec peq">Escolher arquivos</label>
          <div class="ajuda" id="doc-escolhidos" style="margin-top:8px;color:var(--texto-2);font-size:13px">PDF, imagens, Word, Excel, Illustrator, ZIP... até 50 MB cada.</div>
        </div>`,
      textoSalvar: 'Enviar',
      aoAbrir: (form) => {
        form.querySelector('#doc-arqs').addEventListener('change', (ev) => {
          const fs = Array.from(ev.target.files || []);
          document.getElementById('doc-escolhidos').innerHTML = fs.length ? fs.map((f) => `${esc(f.name)} · ${tamanho(f.size)}${f.size > LIMITE ? ' <span style="color:var(--perigo)">(passa de 50 MB)</span>' : ''}`).join('<br>') : 'Nenhum arquivo escolhido.';
        });
      },
      aoSalvar: async (d, form) => {
        const arquivos = Array.from(form.querySelector('#doc-arqs').files || []);
        if (!arquivos.length) throw new Error('Escolha pelo menos um arquivo.');
        const uid = estado.sessao.user.id;
        const nomeUnico = (d.get('nome') || '').trim();
        let enviados = 0;
        for (let arq of arquivos) {
          if (arq.size > LIMITE) { toast(`"${arq.name}" passa de 50 MB e ficou de fora.`, true); continue; }
          // Foto do iPhone vira JPEG para abrir em qualquer lugar (sem reduzir a qualidade)
          if (/\.hei[cf]$/i.test(arq.name) || /hei[cf]/i.test(arq.type)) arq = await App.prepararImagem(arq, 2400, false);
          const caminho = `${uid}/${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${limpar(arq.name)}`;
          const up = await sb.storage.from('documentos').upload(caminho, arq, { contentType: arq.type || 'application/octet-stream' });
          if (up.error) throw up.error;
          const ins = await sb.from('documentos').insert({
            nome: (arquivos.length === 1 && nomeUnico) || semExt(arq.name), categoria: d.get('categoria') || 'outro',
            observacao: (d.get('observacao') || '').trim() || null, arquivo_path: caminho, arquivo_nome: arq.name, tipo: arq.type || null, tamanho: arq.size
          });
          if (ins.error) { await sb.storage.from('documentos').remove([caminho]); throw ins.error; }
          enviados++;
        }
        toast(enviados === 1 ? 'Documento enviado.' : `${enviados} documentos enviados.`);
        App.paginas.documentos().catch(erro);
      }
    });
  }

  function editar(doc) {
    abrirModal({
      titulo: 'Editar documento',
      corpo: `
        <div class="grade g2">
          ${campo('Nome', `<input name="nome" value="${esc(doc.nome)}">`)}
          ${campo('Tipo', `<select name="categoria">${opcoes(CATEGORIAS, doc.categoria)}</select>`)}
        </div>
        <div style="margin-top:12px">${campo('Observação', `<input name="observacao" value="${esc(doc.observacao || '')}">`)}</div>
        <p class="ajuda" style="margin:12px 0 0;color:var(--texto-2);font-size:13px">Arquivo: ${esc(doc.arquivo_nome || '')} · ${tamanho(doc.tamanho || 0)}</p>
        <div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--linha);display:flex;justify-content:flex-end">
          <button type="button" class="botao texto peq" id="doc-remover" style="color:var(--perigo)">Apagar documento</button>
        </div>`,
      aoAbrir: (form) => {
        form.querySelector('#doc-remover').addEventListener('click', async () => {
          if (!confirm(`Apagar "${doc.nome}"? O arquivo será excluído e não dá para desfazer.`)) return;
          const r = await sb.from('documentos').delete().eq('id', doc.id);
          if (r.error) return erro(r.error);
          await sb.storage.from('documentos').remove([doc.arquivo_path]);
          form.closest('.fundo-modal').remove();
          toast('Documento apagado.');
          App.paginas.documentos().catch(erro);
        });
      },
      aoSalvar: async (d) => {
        const nome = (d.get('nome') || '').trim();
        if (!nome) throw new Error('Dê um nome ao documento.');
        const r = await sb.from('documentos').update({ nome, categoria: d.get('categoria'), observacao: (d.get('observacao') || '').trim() || null }).eq('id', doc.id);
        if (r.error) throw r.error;
        toast('Documento atualizado.');
        App.paginas.documentos().catch(erro);
      }
    });
  }
})();
