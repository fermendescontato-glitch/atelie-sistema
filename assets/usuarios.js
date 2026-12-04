/* =====================================================================
   Usuários (só admin): ver todos, criar acesso com senha provisória,
   redefinir senha, bloquear e mudar o papel.
   Tudo passa pela função "usuarios" no Supabase (a chave de servidor
   nunca vem para o navegador).
   ===================================================================== */
(function () {
  'use strict';
  const App = window.App;
  const { sb, esc, toast, erro, abrirModal, campo, opcoes, area, ehAdmin } = App;

  async function chamar(corpo) {
    const { data, error } = await sb.functions.invoke('usuarios', { body: corpo });
    if (error) {
      // Mensagem clara para cada tipo de problema, para saber o que conferir no Supabase
      const status = error.context && error.context.status;
      let msg = error.message, doServidor = '';
      try { const j = await error.context.clone().json(); doServidor = (j && (j.erro || j.message || j.msg)) || ''; } catch (_) { /* sem corpo */ }
      if (doServidor) msg = doServidor;
      if (error.name === 'FunctionsFetchError' || /Failed to send/i.test(error.message))
        msg = 'Não consegui falar com a função "usuarios" no Supabase. Confira: 1) se ela aparece em Edge Functions com esse nome exato; 2) se o "Verify JWT" dela está igual ao da função "assistente"; 3) a aba Logs da função.';
      else if (status === 404) msg = 'A função "usuarios" não foi encontrada no Supabase. Confira o nome (usuarios, sem acento) e se o Deploy terminou.';
      else if (status === 401 && !doServidor) msg = 'O Supabase recusou o acesso à função (401). Desligue o "Verify JWT" da função "usuarios", como na função "assistente".';
      else if (status >= 500 && !doServidor) msg = `A função "usuarios" deu erro (${status}). Veja a aba Logs dela no Supabase.`;
      throw new Error(msg);
    }
    if (data && data.erro) throw new Error(data.erro);
    return data;
  }

  const dataHora = (d) => (d ? new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Nunca entrou');

  // Senha + repetir senha, com olho para mostrar
  App.camposSenha = (rotulo = 'Senha provisória') => `
    <div class="grade g2">
      ${campo(rotulo, '<div class="com-sufixo"><input type="password" name="senha" minlength="8" autocomplete="new-password" required><button type="button" class="ver-senha" aria-label="Mostrar senha">ver</button></div>', '', 'Pelo menos 8 caracteres.')}
      ${campo('Repetir a senha', '<div class="com-sufixo"><input type="password" name="senha2" minlength="8" autocomplete="new-password" required><button type="button" class="ver-senha" aria-label="Mostrar senha">ver</button></div>')}
    </div>
    <div class="ajuda" data-confere style="font-size:13px;margin-top:6px;min-height:18px"></div>`;
  App.ligarSenha = (form) => {
    form.querySelectorAll('.ver-senha').forEach((b) => b.addEventListener('click', () => {
      const i = b.parentElement.querySelector('input'); const ver = i.type === 'password';
      i.type = ver ? 'text' : 'password'; b.textContent = ver ? 'ocultar' : 'ver';
    }));
    const conf = () => {
      const a = form.senha.value, b = form.senha2.value, c = form.querySelector('[data-confere]');
      if (!a && !b) { c.textContent = ''; return; }
      if (a.length < 8) { c.innerHTML = '<span style="color:var(--perigo)">A senha precisa ter pelo menos 8 caracteres.</span>'; return; }
      c.innerHTML = b && a !== b ? '<span style="color:var(--perigo)">As senhas não são iguais.</span>' : b ? '<span style="color:var(--oliva, #6b6510)">As senhas conferem.</span>' : '';
    };
    form.senha.addEventListener('input', conf); form.senha2.addEventListener('input', conf);
  };
  App.validarSenha = (d) => {
    const a = d.get('senha') || '', b = d.get('senha2') || '';
    if (a.length < 8) throw new Error('A senha precisa ter pelo menos 8 caracteres.');
    if (a !== b) throw new Error('As duas senhas não são iguais. Digite de novo.');
    return a;
  };

  App.paginas.usuarios = async function () {
    if (!ehAdmin()) { area().innerHTML = '<div class="vazio">Só o admin vê esta página.</div>'; return; }
    area().innerHTML = '<div class="carregando">Carregando...</div>';
    const { usuarios } = await chamar({ acao: 'listar' });
    const ativos = usuarios.filter((u) => !u.bloqueado).length;
    area().innerHTML = `
      <div class="cabecalho">
        <div><h1>Usuários</h1><p>${usuarios.length} ${usuarios.length === 1 ? 'acesso' : 'acessos'} · ${ativos} ${ativos === 1 ? 'ativo' : 'ativos'}. Quem recebe senha provisória cria a própria no primeiro acesso.</p></div>
        <button class="botao" id="novo-usuario">+ Novo usuário</button>
      </div>
      <div class="tabela-rolagem"><table class="lista">
        <thead><tr><th>Nome</th><th>E-mail</th><th>Papel</th><th>Situação</th><th>Último acesso</th><th></th></tr></thead>
        <tbody>${usuarios.map((u) => `
          <tr class="${u.bloqueado ? 'inativo' : ''}">
            <td><strong>${esc(u.nome || '(sem nome)')}</strong>${u.nome_marca ? `<br><span style="font-size:12px;color:var(--texto-2)">${esc(u.nome_marca)}</span>` : ''}${u.eu ? ' <span class="selo">você</span>' : ''}</td>
            <td>${esc(u.email)}</td>
            <td>${u.papel === 'admin' ? '<span class="selo">Admin</span>' : 'Artesã'}${u.padrao_global ? '<br><span style="font-size:12px;color:var(--texto-2)">base padrão</span>' : ''}</td>
            <td>${u.bloqueado ? '<span class="selo status-cancelada">Bloqueado</span>' : u.trocar_senha ? '<span class="selo status-pendente">Falta criar a senha</span>' : '<span class="selo status-quitada">Ativo</span>'}</td>
            <td style="font-size:13px">${dataHora(u.ultimo_acesso)}</td>
            <td style="white-space:nowrap">
              <button type="button" class="botao texto peq" data-editar="${u.id}">Editar</button>
              <button type="button" class="botao texto peq" data-senha="${u.id}">Nova senha</button>
              ${u.eu ? '' : `<button type="button" class="botao texto peq" data-bloq="${u.id}" style="${u.bloqueado ? '' : 'color:var(--perigo)'}">${u.bloqueado ? 'Desbloquear' : 'Bloquear'}</button>`}
            </td>
          </tr>`).join('')}</tbody></table></div>`;
    const achar = (id) => usuarios.find((u) => u.id === id);
    const recarregar = () => App.paginas.usuarios().catch(erro);
    document.getElementById('novo-usuario').addEventListener('click', () => formNovo(recarregar));
    area().querySelectorAll('[data-editar]').forEach((b) => b.addEventListener('click', () => formEditar(achar(b.dataset.editar), recarregar)));
    area().querySelectorAll('[data-senha]').forEach((b) => b.addEventListener('click', () => formSenha(achar(b.dataset.senha), recarregar)));
    area().querySelectorAll('[data-bloq]').forEach((b) => b.addEventListener('click', async () => {
      const u = achar(b.dataset.bloq);
      const bloquear = !u.bloqueado;
      if (!confirm(bloquear ? `Bloquear o acesso de ${u.nome || u.email}? Ela não consegue mais entrar, mas os dados ficam guardados.` : `Liberar de novo o acesso de ${u.nome || u.email}?`)) return;
      try { await chamar({ acao: bloquear ? 'bloquear' : 'desbloquear', id: u.id }); toast(bloquear ? 'Acesso bloqueado.' : 'Acesso liberado.'); recarregar(); } catch (e) { erro(e); }
    }));
  };

  function formNovo(recarregar) {
    abrirModal({
      titulo: 'Novo usuário',
      textoSalvar: 'Criar acesso',
      corpo: `
        <div class="grade g2">
          ${campo('Nome', '<input name="nome" required placeholder="Ex.: Maria Souza">')}
          ${campo('Nome da marca (opcional)', '<input name="nome_marca" placeholder="Ex.: Ateliê Maria">')}
          ${campo('E-mail', '<input type="email" name="email" required autocomplete="off" placeholder="email@exemplo.com">', '', 'É o login dela.')}
          ${campo('Papel', `<select name="papel">${opcoes({ artesa: 'Artesã', admin: 'Admin (vê e gerencia tudo)' }, 'artesa')}</select>`)}
        </div>
        <div style="margin-top:14px">${App.camposSenha('Senha provisória')}</div>
        <p class="ajuda" style="margin:10px 0 0;color:var(--texto-2);font-size:13px">Passe o e-mail e a senha provisória para a artesã. No primeiro acesso, o sistema pede para ela criar a senha dela.</p>`,
      aoAbrir: (form) => App.ligarSenha(form),
      aoSalvar: async (d) => {
        const senha = App.validarSenha(d);
        const email = (d.get('email') || '').trim();
        await chamar({ acao: 'criar', nome: (d.get('nome') || '').trim(), nome_marca: (d.get('nome_marca') || '').trim(), email, papel: d.get('papel'), senha });
        toast(`Acesso criado para ${email}.`);
        recarregar();
      }
    });
  }

  function formSenha(u, recarregar) {
    abrirModal({
      titulo: u.eu ? 'Trocar a minha senha' : `Nova senha provisória · ${u.nome || u.email}`,
      textoSalvar: 'Salvar senha',
      corpo: `${App.camposSenha(u.eu ? 'Nova senha' : 'Senha provisória')}
        ${u.eu ? '' : '<p class="ajuda" style="margin:10px 0 0;color:var(--texto-2);font-size:13px">Use quando ela esquecer a senha. No próximo acesso, ela cria a senha dela de novo.</p>'}`,
      aoAbrir: (form) => App.ligarSenha(form),
      aoSalvar: async (d) => {
        const senha = App.validarSenha(d);
        await chamar({ acao: 'senha', id: u.id, senha });
        toast('Senha salva.');
        recarregar();
      }
    });
  }

  function formEditar(u, recarregar) {
    abrirModal({
      titulo: 'Editar usuário',
      corpo: `
        <div class="grade g2">
          ${campo('Nome', `<input name="nome" value="${esc(u.nome || '')}">`)}
          ${campo('Nome da marca', `<input name="nome_marca" value="${esc(u.nome_marca || '')}">`)}
          ${campo('E-mail', `<input value="${esc(u.email)}" disabled>`, '', 'O e-mail é o login e não muda por aqui.')}
          ${campo('Papel', `<select name="papel" ${u.eu ? 'disabled' : ''}>${opcoes({ artesa: 'Artesã', admin: 'Admin (vê e gerencia tudo)' }, u.papel)}</select>`)}
        </div>`,
      aoSalvar: async (d) => {
        await chamar({ acao: 'editar', id: u.id, nome: d.get('nome') || '', nome_marca: d.get('nome_marca') || '', papel: u.eu ? undefined : d.get('papel') });
        toast('Usuário atualizado.');
        recarregar();
      }
    });
  }
})();
