' dotnet run            (optional: dotnet run -- South 1000)
Imports System.Globalization
Imports System.IO
Imports System.Text
Imports ReportDesigner

Module Program
    Sub Main(args As String())
        Dim sharedDir As String = Path.Combine("..", "shared")
        Dim report As String = File.ReadAllText(Path.Combine(sharedDir, "sales.report.json"))
        Dim rows As String = File.ReadAllText(Path.Combine(sharedDir, "sales.data.json"))
        ' a thermal/label printer has nothing to do with the sales register above; it's a second, self-contained report
        ' (examples/shared/receipt.report.json, the same one templates/receipt.report.json ships as a starting point)
        Dim receiptReport As String = File.ReadAllText(Path.Combine(sharedDir, "receipt.report.json"))
        Dim receiptRequest As String = "{""report"":" & receiptReport & ",""now"":""2026-11-30T09:00:00Z""}"
        Dim region As String = If(args.Length > 0, args(0), "")
        Dim min As Double = If(args.Length > 1, Double.Parse(args(1), CultureInfo.InvariantCulture), 500)

        Dim request As String = "{""report"":" & report &
            ",""parameters"":{""Region"":""" & region & """,""MinAmount"":" & min.ToString(CultureInfo.InvariantCulture) & "}" &
            ",""data"":{""sales"":" & rows & "}" &
            ",""now"":""2026-11-30T09:00:00Z""}"

        Directory.CreateDirectory("out")
        Using engine As New ReportEngine()
            Save("sales.pdf", engine.RenderPdf(request))
            Save("sales.html", Encoding.UTF8.GetBytes(engine.RenderHtml(request)))
            Save("sales.xlsx", engine.RenderXlsx(request))
            Save("sales.docx", engine.RenderDocx(request))
            Save("sales.csv", Encoding.UTF8.GetBytes(engine.RenderCsv(request)))

            ' receipt printer formats: a thermal receipt (ESC/POS) and two label-printer dialects (Zebra ZPL, Eltron EPL)
            Save("receipt.escpos", engine.RenderEscpos(receiptRequest))
            Save("receipt.zpl", engine.RenderZpl(receiptRequest))
            Save("receipt.epl", engine.RenderEpl(receiptRequest))
        End Using
    End Sub

    Sub Save(name As String, bytes As Byte())
        File.WriteAllBytes(Path.Combine("out", name), bytes)
        Console.WriteLine($"wrote out/{name} ({bytes.Length} bytes)")
    End Sub
End Module
