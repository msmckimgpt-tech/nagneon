// Conservative request recognition. Mentioning a hint or being stuck is not
// permission to give one; model instructions still interpret the full speech.
export function adviceIntent(speech=''){
  const text=String(speech).normalize('NFKC').toLowerCase()
    // Repair only word-internal apostrophes; actual quoted requests stay quoted.
    .replace(/(?<=[a-z])[‘’ʼ](?=[a-z])/gu,"'")
    .replace(/"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|『[^』\n]*』/gu,'');
  let requested=false,refused=false,single=false;
  for(const clause of text.split(/(?<=[.!?。！？\n])|(?<=말고)\s+|\s*(?:그런데|하지만|근데|대신)\s*/u)){
    const topic=/(?:훈수|힌트|공략|정답|도움|스포일러)/u.test(clause);
    const methodTopic=/(?:(?:피하는|깨는|잡는|넘기는|넘는|막는|쓰는|가는|푸는|여는|파훼)\s*법|파훼법|공략법|대처법)/u.test(clause);
    const choice=/(?:골라|고르|선택|추천)/u.test(clause);
    const declined=((topic||methodTopic)&&/(?:말고|말아|말자|싫|필요\s*없|하지|금지|그만|안\s*(?:해|줘|주)|사양)/u.test(clause))
      ||(choice&&/(?:주지\s*(?:마|말)|하지\s*(?:마|말)|해\s*주지\s*(?:마|말)|주지는?\s*말|주지\s*않|필요\s*없|금지|그만|말고|말아|말자)/u.test(clause))
      ||/(?:훈수|힌트|공략|정답|도움|스포일러)(?:는|은|도)?\s*없이/u.test(clause)
      ||/(?:알려\s*주지|도와\s*주지|말하지)\s*(?:마|말)|(?:no|without|stop|don't|do not)\b.{0,30}\b(?:hints?|advice|help|backseating)\b/u.test(clause)
      ||/\b(?:shouldn't|should\s+not|mustn't|must\s+not|(?:can|could|would|will)\s+you\s+not)\s+(?:(?:give|tell|show|offer|provide)\b.{0,30}\b(?:hints?|advice|help|answers?)\b|(?:help|backseat|spoil)\b)/u.test(clause)
      ||(requested&&/(?:이제|지금은).{0,10}(?:필요\s*없|그만|괜찮)/u.test(clause));
    if(declined){requested=false;refused=true;single=false;continue;}
    // Recounting an earlier request does not renew it.
    if(/(?:부탁|요청|알려\s*달라|도와\s*달라).{0,12}(?:했|했던|했었|하던|했더|했잖|고\s*말했)/u.test(clause)
      ||(choice&&/(?:달라|줘|주세요|줄래).{0,8}(?:라고|고)\s*(?:했|말했|하던|했던|했었|했더|했잖)/u.test(clause)))continue;
    if((topic&&/(?:부탁|(?:해|알려|가르쳐|찾아|검색해|설명해)\s*(?:줘|주|줄)|(?:하나|조금|좀|만)\s*(?:줘|주|줄)|듣고\s*싶|가능할까|해도\s*돼)/u.test(clause))
      ||(methodTopic&&/(?:(?:알려|가르쳐|설명해|말해)\s*(?:줘|주|줄)|어떻게)/u.test(clause))
      ||/^\s*(?:훈수|힌트|공략)(?:\s*(?:좀|부탁))?[.!?\s]*$/u.test(clause)
      ||/도와\s*(?:줘|주세|주실|줄래|줄\s*수)|\b(?:help me|can you help|give me (?:a |some |one |a single )?hints?)\b/u.test(clause)
      ||/^\s*help[!?.\s]*$/u.test(clause)
      ||/(?:골라|추천해|선택해)\s*(?:줘요?|주세요|주실래요?|줄래요?|줄\s*수\s*있(?:어|을까|나요|어요))(?=$|[\s,.!?。！？~ㅋㅎ])/u.test(clause)
      ||(/(?:뭐|뭘|무엇을|어느\s*(?:거|것)|어떤\s*(?:거|것|카드))\s*(?:를\s*)?(?:골라\s*볼까|고를까|고르면\s*(?:좋|될)|선택할까)/u.test(clause)
        &&!/(?:골라\s*볼까|고를까|선택할까)(?:라고|고)?\s*(?:했|생각|혼잣말)/u.test(clause))
      ||/(?:어떻게|어디로|어디를|뭘|무엇을|어느\s*쪽|어떤\s*카드).{0,25}(?:해야|하면|풀|깨|이기|가야|골라|고르|선택|써야|눌러|누르면)/u.test(clause)){
      requested=true;refused=false;
      single=/(?:하나\s*만|한\s*(?:가지|개|장)\s*만|딱\s*(?:하나|한\s*(?:가지|개|장))|\b(?:one|single)\s+hint\b)/u.test(clause);
    }
  }
  return {requested,refused,single};
}

export function requestsAdvice(speech='',mode='on-request'){
  return mode!=='never'&&adviceIntent(speech).requested;
}

// Permission belongs to this speech batch, never to a question still visible
// in chat history or to a subsequent screen sample. Content classification is
// supplied by the model; the server enforces its admitted hint budget.
export function liveAdvicePolicy(speech='',mode='on-request',history=[]){
  const intent=adviceIntent(speech);
  // An explicit single-hint/refusal boundary also overrides the otherwise
  // open policy until another request. Only retained real streamer words count.
  const boundary=mode==='always'?history.filter(m=>m.kind==='streamer'&&!m.fictional).map(m=>adviceIntent(m.text)).filter(i=>i.requested||i.refused).at(-1):null;
  const open=mode==='always'&&!boundary?.single&&!boundary?.refused;
  const allowed=mode!=='never'&&!intent.refused&&(open||intent.requested);
  return {allowed,scope:allowed?(intent.requested?'current-speech':'open'):'closed',maxMessages:allowed?(intent.single?1:null):0};
}
