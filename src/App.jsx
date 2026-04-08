import { useEffect, useState } from 'react'
import './App.css'
import { db } from './firebase'
import {
  addDoc,
  collection,
  getDocs,
  serverTimestamp,
} from 'firebase/firestore'

export default function App() {
  const [title, setTitle] = useState('')
  const [books, setBooks] = useState([])
  const [message, setMessage] = useState('読み込み中...')

  const fetchBooks = async () => {
    try {
      const snapshot = await getDocs(collection(db, 'textbooks'))
      const list = snapshot.docs.map((doc) => ({
        id: doc.id,
        ...doc.data(),
      }))
      setBooks(list)
      setMessage('Firestore との接続は成功です。')
    } catch (error) {
      console.error(error)
      setMessage('Firestore の読み込みに失敗しました。')
    }
  }

  const addSampleBook = async () => {
    try {
      await addDoc(collection(db, 'textbooks'), {
        title: title || 'サンプル参考書',
        subject: '数学',
        totalPages: 200,
        startDate: '2026-04-08',
        targetDate: '2026-05-31',
        excludedRanges: ['1-4', '195-200'],
        chapters: [],
        createdAt: serverTimestamp(),
      })
      setTitle('')
      setMessage('Firestore に保存しました。')
      await fetchBooks()
    } catch (error) {
      console.error(error)
      setMessage('Firestore への保存に失敗しました。')
    }
  }

  useEffect(() => {
    fetchBooks()
  }, [])

  return (
    <div className="app">
      <div className="card">
        <h1>参考書進捗アプリ</h1>
        <p className="message">{message}</p>

        <div className="row">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="参考書名を入力"
          />
          <button onClick={addSampleBook}>保存テスト</button>
        </div>

        <button className="secondary" onClick={fetchBooks}>
          再読み込み
        </button>

        <h2>Firestore にあるデータ</h2>

        {books.length === 0 ? (
          <p>まだデータはありません。</p>
        ) : (
          <ul className="bookList">
            {books.map((book) => (
              <li key={book.id}>
                <strong>{book.title}</strong>
                <div>科目: {book.subject}</div>
                <div>総ページ数: {book.totalPages}</div>
                <div>開始日: {book.startDate}</div>
                <div>終了予定日: {book.targetDate}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}