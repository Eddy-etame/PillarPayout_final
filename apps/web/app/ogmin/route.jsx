import { ImageResponse } from 'next/og';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET() {
  return new ImageResponse(<div style={{display:'flex',width:'100%',height:'100%',background:'#08090D',color:'#ECE7DD',fontSize:60,alignItems:'center',justifyContent:'center'}}>OK</div>, { width: 600, height: 315 });
}
