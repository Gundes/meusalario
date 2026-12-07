/* Meu Salário Órion: contador público. Não inicia recolha de dados sem consentimento. */
(()=>{
 'use strict';
 const CONSENT_KEY='nova_analytics_consent_v1';
 const MEASUREMENT_ID='G-EHQGD5Z0W0';
 let started=false, stats=null;
 function startPreviouslyConsentedAnalytics(){
  if(started||localStorage.getItem(CONSENT_KEY)!=='yes')return;
  started=true;
  window.dataLayer=window.dataLayer||[];
  function gtag(){window.dataLayer.push(arguments)}
  window.gtag=gtag;
  gtag('js',new Date());
  gtag('config',MEASUREMENT_ID,{send_page_view:true});
  const script=document.createElement('script');
  script.async=true;
  script.src='https://www.googletagmanager.com/gtag/js?id='+encodeURIComponent(MEASUREMENT_ID);
  document.head.appendChild(script);
 }
 const fmt=value=>typeof value==='number'&&Number.isFinite(value)?new Intl.NumberFormat('pt-PT').format(value):'Indisponível';
 function render(){
  const main=document.getElementById('view');if(!main)return;
  const heading=[...main.querySelectorAll('h1')].find(x=>x.textContent.trim()==='Sobre a aplicação');
  if(!heading)return;
  let card=document.getElementById('nova-analytics-card');
  if(!card){card=document.createElement('div');card.id='nova-analytics-card';card.className='card'}
  const history=[...main.querySelectorAll('h2')].find(x=>x.textContent.trim()==='Histórico de versões');
  const historyCard=history?.closest('.card');
  if(historyCard){if(historyCard.previousElementSibling!==card)historyCard.before(card)}else if(heading.nextElementSibling!==card)heading.after(card);
  const markup='<h2>Estatísticas da aplicação</h2>'+
   '<div class="row"><span>👁️ Visualizações totais</span><strong>'+fmt(stats?.pageViews)+'</strong></div>'+
   '<div class="row"><span>👥 Visitantes únicos</span><strong>'+fmt(stats?.totalUsers)+'</strong></div>'+
   '<p style="font-size:12px;opacity:.75;margin-bottom:0">Atualização diária.</p>';
  if(card.innerHTML!==markup)card.innerHTML=markup;
 }
 async function load(){
  try{const r=await fetch('./analytics-stats.json',{cache:'no-store'});if(!r.ok)throw Error('No data');const data=await r.json();if(!Number.isFinite(data.pageViews)||!Number.isFinite(data.totalUsers))throw Error('Invalid data');stats=data}catch{stats=null}
  render();
 }
 function init(){
  // Sem popup. Só mede visitas de quem já deu consentimento anteriormente.
  startPreviouslyConsentedAnalytics();
  load();
  const main=document.getElementById('view');
  if(main){let queued=false;new MutationObserver(()=>{if(queued)return;queued=true;queueMicrotask(()=>{queued=false;render()})}).observe(main,{childList:true,subtree:false})}
  setInterval(load,6*60*60*1000);
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
